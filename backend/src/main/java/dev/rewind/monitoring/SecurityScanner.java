package dev.rewind.monitoring;

import dev.rewind.platform.events.ActivitySignal;
import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.organization.OrganizationService;
import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.recovery.DuplicatePostingDetector;
import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Checks records that already exist against the {@link Rule}s, in the background.
 *
 * <p>Detection never runs inside a business transaction and writes only to the alert tables, so it
 * cannot delay, change or undo a stock operation. One scan of a workspace runs at a time (an
 * advisory lock that no other code takes); scanning the same records again finds nothing new.
 */
@Component
@RequiresDatabase
public class SecurityScanner {

  private static final String SERVER = "server";
  /** How far back a rule about repetition looks, even when the workspace was scanned recently. */
  private static final Duration LOOKBACK = Duration.ofHours(24);
  /** Security events are written a few seconds after they happen; look back far enough not to miss one. */
  private static final Duration LATE_WRITES = Duration.ofMinutes(5);
  private static final int MAX_MOMENTS = 20;
  /** The longest an otherwise idle server goes without looking, for changes made outside it. */
  private static final Duration IDLE_RESCAN = Duration.ofHours(6);
  private static final Logger log = LoggerFactory.getLogger(SecurityScanner.class);

  private final JdbcClient jdbc;
  private final AlertWriter alerts;
  private final DuplicatePostingDetector duplicates;
  private final OrganizationService organizations;
  private final MonitoringProperties properties;
  private final TransactionTemplate tx;
  private final ScheduledExecutorService schedule;
  private final ActivitySignal activity;
  private long seenActivity;
  private Instant lastScan = Instant.EPOCH;

  SecurityScanner(JdbcClient jdbc, AlertWriter alerts, DuplicatePostingDetector duplicates, OrganizationService organizations,
      MonitoringProperties properties, PlatformTransactionManager transactions, ActivitySignal activity) {
    this.activity = activity;
    this.jdbc = jdbc;
    this.alerts = alerts;
    this.duplicates = duplicates;
    this.organizations = organizations;
    this.properties = properties;
    this.tx = new TransactionTemplate(transactions);
    this.tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    this.tx.setTimeout(60);
    this.schedule = Executors.newSingleThreadScheduledExecutor(Thread.ofPlatform().daemon().name("security-scan").factory());
    long every = properties.scanInterval().toMillis();
    schedule.scheduleWithFixedDelay(this::scanWhenActive, every, every, TimeUnit.MILLISECONDS);
    schedule.scheduleWithFixedDelay(this::removeExpired, Math.min(every, 60_000), Duration.ofHours(6).toMillis(), TimeUnit.MILLISECONDS);
  }

  @PreDestroy
  void close() {
    schedule.shutdownNow();
  }

  /**
   * The scheduled check. With no activity since the last completed one it sends the database
   * nothing, apart from once every {@link #IDLE_RESCAN}.
   */
  public void scanWhenActive() {
    long now = activity.current();
    if (now == seenActivity && Instant.now().isBefore(lastScan.plus(IDLE_RESCAN))) return;
    if (scanAll()) {
      seenActivity = now;
      lastScan = Instant.now();
    }
  }

  /**
   * Scans every workspace with records it has not looked at, and the server's own. Never throws.
   *
   * @return whether everything was checked
   */
  public boolean scanAll() {
    boolean complete = true;
    try {
      for (UUID organization : workspacesWithNews()) {
        try {
          scan(organization);
        } catch (RuntimeException e) {
          complete = false;
          log.warn("security scan failed for a workspace: {}", e.getClass().getSimpleName());
        }
      }
      scanServer();
    } catch (RuntimeException e) {
      complete = false;
      log.warn("security scan failed: {}", e.getClass().getSimpleName());
    }
    return complete;
  }

  private List<UUID> workspacesWithNews() {
    return jdbc.sql("""
            select s.organization_id from event_stream s
            left join security_scan k on k.scope = s.organization_id::text
            where s.last_sequence > coalesce(k.last_sequence, 0)
               or exists (select 1 from security_event e where e.organization_id = s.organization_id
                          and e.last_seen_at > coalesce(k.scanned_until, '-infinity') - interval '5 minutes')
               or exists (select 1 from operation_rejection r where r.organization_id = s.organization_id
                          and r.recorded_at > coalesce(k.scanned_until, '-infinity') - interval '5 minutes')
               or exists (select 1 from recovery_record c where c.organization_id = s.organization_id
                          and c.approved_at > coalesce(k.scanned_until, '-infinity') - interval '5 minutes')""")
        .query(UUID.class).list();
  }

  /** Scans one workspace now. */
  public void scan(UUID organizationId) {
    OrganizationContext org = organizations.findById(organizationId).orElseThrow();
    tx.executeWithoutResult(status -> {
      State state = begin(organizationId.toString());
      long sequence = jdbc.sql("select last_sequence from event_stream where organization_id = ?").param(organizationId).query(Long.class).single();
      access(organizationId, state.from());
      conflicts(organizationId, state.from());
      grants(organizationId, state.from());
      corrections(organizationId, state.from());
      if (sequence > state.lastSequence()) stock(org, state.lastSequence(), sequence);
      alerts.resolveCorrected(organizationId);
      finish(organizationId.toString(), Math.max(sequence, state.lastSequence()), state.now());
    });
  }

  /** Refusals that name no workspace. Their alerts are read by the database owner, not by any endpoint. */
  public void scanServer() {
    tx.executeWithoutResult(status -> {
      State state = begin(SERVER);
      record Row(String reason, int count, Instant first, Instant last) {}
      List<Row> rows = jdbc.sql("""
              select reason, occurrences, first_seen_at, last_seen_at from security_event
              where organization_id is null and category in ('authentication', 'access', 'limit') and last_seen_at > :from
              order by first_seen_at""")
          .param("from", Sql.timestamp(state.from()))
          .query((rs, n) -> new Row(rs.getString("reason"), rs.getInt("occurrences"), Sql.instant(rs, "first_seen_at"), Sql.instant(rs, "last_seen_at")))
          .list();
      rows.stream().collect(Collectors.groupingBy(Row::reason, LinkedHashMap::new, Collectors.toList())).forEach((reason, list) -> {
        Rule rule = "SIGNING_KEYS_UNAVAILABLE".equals(reason) ? Rule.SIGNING_KEYS_DOWN : Rule.SIGN_IN_FAILURES;
        List<Burst.Moment> moments = list.stream()
            .map(r -> new Burst.Moment(r.first(), r.last(), r.first(), r.last(), r.count(), Map.of("reason", r.reason()))).toList();
        repeated(null, rule, reason, moments, state.from(), found -> evidence(found, Map.of("reason", reason)));
      });
      finish(SERVER, 0, state.now());
    });
  }

  /** Removes security events and resolved alerts past their retention. The database keeps anything newer than 30 days. */
  public int removeExpired() {
    try {
      return jdbc.sql("select remove_expired_security_records(:events, :alerts)")
          .param("events", properties.eventRetentionDays()).param("alerts", properties.alertRetentionDays())
          .query(Integer.class).single();
    } catch (RuntimeException e) {
      log.warn("security retention failed: {}", e.getClass().getSimpleName());
      return 0;
    }
  }

  // ---- scan state

  private record State(Instant now, Instant from, long lastSequence) {}

  private State begin(String scope) {
    jdbc.sql("select pg_advisory_xact_lock(hashtextextended(:key, 0))").param("key", "rewind.security-scan|" + scope).query().listOfRows();
    Instant now = jdbc.sql("select clock_timestamp() as now").query((rs, n) -> Sql.instant(rs, "now")).single();
    record Scan(long sequence, Instant until) {}
    Scan scan = jdbc.sql("select last_sequence, scanned_until from security_scan where scope = ?").param(scope)
        .query((rs, n) -> new Scan(rs.getLong("last_sequence"), Sql.instant(rs, "scanned_until"))).optional().orElse(new Scan(0, null));
    Instant from = now.minus(LOOKBACK);
    // After a pause longer than the lookback, start where the last scan stopped.
    if (scan.until() != null && scan.until().minus(LATE_WRITES).isBefore(from)) from = scan.until().minus(LATE_WRITES);
    return new State(now, from, scan.sequence());
  }

  private void finish(String scope, long sequence, Instant now) {
    jdbc.sql("""
            insert into security_scan (scope, last_sequence, scanned_until) values (:scope, :sequence, :until)
            on conflict (scope) do update set last_sequence = excluded.last_sequence, scanned_until = excluded.scanned_until""")
        .param("scope", scope).param("sequence", sequence).param("until", Sql.timestamp(now)).update();
  }

  // ---- repetition

  /**
   * Opens or extends the alert about one subject. After an alert is resolved, only what happened
   * since counts toward a new one.
   */
  private void repeated(UUID organization, Rule rule, String subject, List<Burst.Moment> moments, Instant from,
      Function<Burst.Found, Map<String, Object>> evidence) {
    var latest = alerts.latest(organization, rule, subject).orElse(null);
    if (latest != null && latest.open()) {
      List<Burst.Moment> fresh = moments.stream().filter(m -> m.recordedAt().isAfter(latest.coveredUntil())).toList();
      if (fresh.isEmpty()) return;
      List<Burst.Moment> all = moments.stream().filter(m -> !m.at().isBefore(latest.firstActivityAt())).toList();
      Burst.Found found = Burst.of(all.isEmpty() ? fresh : all);
      // When the alert began before what was read, add only what is new to what it already counted.
      int count = latest.firstActivityAt().isBefore(from)
          ? latest.occurrences() + fresh.stream().filter(m -> m.since().isAfter(latest.coveredUntil())).mapToInt(Burst.Moment::count).sum()
          : Math.max(latest.occurrences(), found.count());
      alerts.extend(latest.id(), found.last(), found.coveredUntil(), count, evidence.apply(found));
      return;
    }
    List<Burst.Moment> unread = latest == null ? moments : moments.stream().filter(m -> m.since().isAfter(latest.coveredUntil())).toList();
    Burst.Found found = Burst.find(unread, rule.threshold(), rule.window());
    if (found != null) {
      alerts.open(organization, rule, rule.severity(), subject, found.first(), found.last(), found.coveredUntil(), found.count(), evidence.apply(found));
    }
  }

  /** The evidence shared by rules about repetition: the given facts, what was seen and when. */
  private static Map<String, Object> evidence(Burst.Found found, Map<String, ?> facts) {
    Map<String, Object> evidence = new LinkedHashMap<>(facts);
    List<Burst.Moment> recent = found.moments().subList(Math.max(0, found.moments().size() - MAX_MOMENTS), found.moments().size());
    evidence.put("moments", recent.stream().map(m -> {
      Map<String, Object> moment = new LinkedHashMap<String, Object>(m.facts());
      moment.put("at", m.at().toString());
      moment.put("count", m.count());
      return moment;
    }).toList());
    return evidence;
  }

  private static List<String> distinct(List<Burst.Moment> moments, String fact) {
    return List.copyOf(moments.stream().map(m -> m.facts().get(fact)).filter(v -> v != null)
        .collect(Collectors.toCollection(TreeSet::new)));
  }

  // ---- refused requests

  private void access(UUID organization, Instant from) {
    record Row(String category, String reason, String subject, String user, boolean member, String permission, int count, Instant first, Instant last) {}
    List<Row> rows = jdbc.sql("""
            select e.category, e.reason, e.subject_hash, e.user_id, e.permission, e.occurrences, e.first_seen_at, e.last_seen_at,
                   exists (select 1 from organization_membership m where m.organization_id = e.organization_id and m.user_id = e.user_id) as member
            from security_event e
            where e.organization_id = :org and e.subject_hash is not null and e.category in ('access', 'limit') and e.last_seen_at > :from
            order by e.first_seen_at""")
        .param("org", organization).param("from", Sql.timestamp(from))
        .query((rs, n) -> new Row(rs.getString("category"), rs.getString("reason"), rs.getString("subject_hash"), rs.getString("user_id"),
            rs.getBoolean("member"), rs.getString("permission"), rs.getInt("occurrences"), Sql.instant(rs, "first_seen_at"),
            Sql.instant(rs, "last_seen_at")))
        .list();
    record Subject(Rule rule, String hash) {}
    Map<Subject, List<Row>> grouped = new LinkedHashMap<>();
    for (Row row : rows) {
      Rule rule = "limit".equals(row.category()) ? Rule.REQUEST_FLOOD : switch (row.reason()) {
        case "NOT_A_MEMBER", "UNKNOWN_ACCOUNT" -> Rule.OUTSIDER_ATTEMPTS;
        case "MEMBERSHIP_INACTIVE", "ACCOUNT_DISABLED" -> Rule.FORMER_MEMBER_ATTEMPTS;
        case "INSUFFICIENT_PERMISSION" -> Rule.PERMISSION_ATTEMPTS;
        default -> null;
      };
      if (rule != null) grouped.computeIfAbsent(new Subject(rule, row.subject()), k -> new ArrayList<>()).add(row);
    }
    grouped.forEach((subject, list) -> {
      List<Burst.Moment> moments = list.stream().map(r -> {
        Map<String, String> facts = new LinkedHashMap<>();
        if (r.permission() != null) facts.put("permission", r.permission());
        return new Burst.Moment(r.first(), r.last(), r.first(), r.last(), r.count(), facts);
      }).toList();
      // A person who is not part of the workspace is shown only as a short reference, never by account.
      Map<String, Object> facts = new LinkedHashMap<>();
      facts.put("accountRef", subject.hash().substring(0, 8));
      list.stream().filter(Row::member).map(Row::user).findFirst().ifPresent(user -> facts.put("userId", user));
      repeated(organization, subject.rule(), subject.hash(), moments, from, found -> {
        Map<String, Object> evidence = evidence(found, facts);
        evidence.put("permissions", distinct(found.moments(), "permission"));
        return evidence;
      });
    });
  }

  // ---- conflicting changes

  private void conflicts(UUID organization, Instant from) {
    record Row(String actor, String reason, String operation, String subject, Instant at) {}
    List<Row> rows = jdbc.sql("""
            select actor_id, reason, operation, subject, recorded_at from operation_rejection
            where organization_id = :org and reason in ('VERSION_CONFLICT', 'STALE_PREVIEW', 'IDEMPOTENCY_CONFLICT') and recorded_at > :from
            order by recorded_at""")
        .param("org", organization).param("from", Sql.timestamp(from))
        .query((rs, n) -> new Row(rs.getString("actor_id"), rs.getString("reason"), rs.getString("operation"), rs.getString("subject"),
            Sql.instant(rs, "recorded_at")))
        .list();
    record Subject(Rule rule, String actor) {}
    Map<Subject, List<Row>> grouped = new LinkedHashMap<>();
    for (Row row : rows) {
      Rule rule = "IDEMPOTENCY_CONFLICT".equals(row.reason()) ? Rule.REUSED_REQUEST_KEY : Rule.CONFLICTING_CHANGES;
      grouped.computeIfAbsent(new Subject(rule, row.actor()), k -> new ArrayList<>()).add(row);
    }
    grouped.forEach((subject, list) -> {
      List<Burst.Moment> moments = list.stream().map(r -> {
        Map<String, String> facts = new LinkedHashMap<>();
        facts.put("reason", r.reason());
        facts.put("operation", r.operation());
        if (r.subject() != null) facts.put("record", r.subject());
        return new Burst.Moment(r.at(), r.at(), r.at(), r.at(), 1, facts);
      }).toList();
      repeated(organization, subject.rule(), subject.actor(), moments, from,
          found -> evidence(found, Map.of("userId", subject.actor(), "records", distinct(found.moments(), "record"))));
    });
  }

  // ---- privileged activity

  private void grants(UUID organization, Instant from) {
    record Row(long id, String reason, String role, UUID user, Instant at) {}
    jdbc.sql("""
            select e.id, e.reason, e.detail, e.user_id, e.last_seen_at from security_event e
            where e.organization_id = :org and e.category = 'account' and e.last_seen_at > :from
              and ((e.reason = 'ROLE_CHANGED' and e.detail in ('administrator', 'recovery_approver'))
                   or (e.reason = 'MEMBERSHIP_ADDED' and e.detail = 'administrator' and not exists (
                       select 1 from personal_organization p where p.organization_id = e.organization_id and p.user_id = e.user_id)))""")
        .param("org", organization).param("from", Sql.timestamp(from))
        .query((rs, n) -> new Row(rs.getLong("id"), rs.getString("reason"), rs.getString("detail"), rs.getObject("user_id", UUID.class),
            Sql.instant(rs, "last_seen_at")))
        .list()
        .forEach(r -> alerts.once(organization, Rule.ADMIN_ACCESS_GRANTED, Rule.ADMIN_ACCESS_GRANTED.severity(), "event-" + r.id(), r.at(), r.at(), 1,
            Map.of("userId", r.user().toString(), "role", r.role(), "change", r.reason())));
  }

  private void corrections(UUID organization, Instant from) {
    record Row(UUID id, String incident, String transaction, String evidence, String actor, boolean ownEntry, Instant at) {}
    List<Row> rows = jdbc.sql("""
            select r.id, i.incident_ref, e.transaction_id, r.evidence_state, r.actor_id, r.approved_at,
                   exists (select 1 from audit_event a where a.organization_id = r.organization_id and a.event_id = r.flagged_event_id
                           and a.action = 'inventory.movement_executed' and a.actor_id = r.actor_id)
                   and (select count(*) from organization_membership m where m.organization_id = r.organization_id and m.status = 'active') > 1 as own_entry
            from recovery_record r
            join incident i on i.organization_id = r.organization_id and i.id = r.incident_id
            join inventory_event e on e.organization_id = r.organization_id and e.id = r.flagged_event_id
            where r.organization_id = :org and r.approved_at > :from""")
        .param("org", organization).param("from", Sql.timestamp(from))
        .query((rs, n) -> new Row(rs.getObject("id", UUID.class), rs.getString("incident_ref"), rs.getString("transaction_id"),
            rs.getString("evidence_state"), rs.getString("actor_id"), rs.getBoolean("own_entry"), Sql.instant(rs, "approved_at")))
        .list();
    for (Row row : rows) {
      Map<String, Object> evidence = Map.of("incidentRef", row.incident(), "transactions", List.of(row.transaction()), "userId", row.actor());
      if ("missing".equals(row.evidence())) {
        alerts.once(organization, Rule.UNSUPPORTED_CORRECTION, Rule.UNSUPPORTED_CORRECTION.severity(), row.id().toString(), row.at(), row.at(), 1, evidence);
      }
      if (row.ownEntry()) {
        alerts.once(organization, Rule.SELF_APPROVED_CORRECTION, Rule.SELF_APPROVED_CORRECTION.severity(), row.id().toString(), row.at(), row.at(), 1,
            evidence);
      }
    }
  }

  // ---- stock entries

  private void stock(OrganizationContext org, long after, long upTo) {
    record Entry(long id, long sequence, long position, String transaction, int quantity, String document, String actor, Instant occurred,
        Instant recorded, String facility, String zone, String sku, Long before, boolean corrected) {}
    UUID organization = org.organizationId();
    // New adjustments, with the stock held just before each one (unknown without an opening balance).
    List<Entry> adjustments = jdbc.sql("""
            select e.id, e.sequence, e.position_id, e.transaction_id, e.quantity, e.document_ref, e.reported_actor, e.occurred_at, e.recorded_at,
                   f.code as facility, z.code as zone, pr.sku,
                   case when exists (select 1 from inventory_event o where o.organization_id = e.organization_id and o.position_id = e.position_id
                                     and o.event_type = 'opening_balance' and o.sequence < e.sequence)
                        then (select sum(b.quantity) from inventory_event b where b.organization_id = e.organization_id
                              and b.position_id = e.position_id and b.sequence < e.sequence) end as before,
                   exists (select 1 from inventory_event c where c.organization_id = e.organization_id and c.compensates_event_id = e.id) as corrected
            from inventory_event e
            join inventory_position p on p.organization_id = e.organization_id and p.id = e.position_id
            """ + Sql.POSITION_JOINS + """

            where e.organization_id = :org and e.event_type = 'adjustment' and e.sequence > :after and e.sequence <= :upTo
            order by e.sequence""")
        .param("org", organization).param("after", after).param("upTo", upTo)
        .query((rs, n) -> new Entry(rs.getLong("id"), rs.getLong("sequence"), rs.getLong("position_id"), rs.getString("transaction_id"),
            rs.getInt("quantity"), rs.getString("document_ref"), rs.getString("reported_actor"), Sql.instant(rs, "occurred_at"),
            Sql.instant(rs, "recorded_at"), rs.getString("facility"), rs.getString("zone"), rs.getString("sku"), Sql.nullableLong(rs, "before"),
            rs.getBoolean("corrected")))
        .list();

    for (Entry entry : adjustments) {
      if (entry.corrected()) continue;
      int size = Math.abs(entry.quantity());
      Long held = entry.before() != null && entry.before() > 0 ? entry.before() : null;
      boolean large = size >= Rule.LARGE_UNITS
          || (held != null && size >= Rule.LARGE_SHARE_UNITS && size * 100L >= held * Rule.LARGE_SHARE_PERCENT);
      if (!large) continue;
      Rule.Severity severity = held != null && size * 100L >= held * Rule.URGENT_SHARE_PERCENT ? Rule.Severity.HIGH : Rule.LARGE_ADJUSTMENT.severity();
      Map<String, Object> evidence = entryEvidence(entry.facility(), entry.zone(), entry.sku(), entry.quantity(), entry.document(), entry.actor());
      evidence.put("transactions", List.of(entry.transaction()));
      if (entry.before() != null) evidence.put("stockBefore", entry.before());
      alerts.once(organization, Rule.LARGE_ADJUSTMENT, severity, entry.transaction(), entry.occurred(), entry.recorded(), 1, evidence);
    }

    writeDowns(organization, adjustments.stream().filter(a -> a.quantity() < 0 && a.actor() != null).toList().stream()
        .collect(Collectors.toMap(Entry::actor, Entry::occurred, (a, b) -> a.isBefore(b) ? a : b, LinkedHashMap::new)));

    for (var pair : duplicates.pairs(org)) {
      if (pair.compensated()) continue;
      record Flagged(long sequence, int quantity, String document, String actor, Instant occurred, Instant recorded, Instant originalAt, String incident) {}
      Flagged flagged = jdbc.sql("""
              select d.sequence, d.quantity, d.document_ref, d.reported_actor, d.occurred_at, d.recorded_at, o.occurred_at as original_at,
                     (select i.incident_ref from incident_event ie join incident i on i.organization_id = ie.organization_id and i.id = ie.incident_id
                      where ie.organization_id = d.organization_id and ie.event_id = d.id and ie.role = 'flagged' limit 1) as incident_ref
              from inventory_event d join inventory_event o on o.organization_id = d.organization_id and o.id = :original
              where d.organization_id = :org and d.id = :duplicate""")
          .param("org", organization).param("original", pair.originalEventId()).param("duplicate", pair.duplicateEventId())
          .query((rs, n) -> new Flagged(rs.getLong("sequence"), rs.getInt("quantity"), rs.getString("document_ref"), rs.getString("reported_actor"),
              Sql.instant(rs, "occurred_at"), Sql.instant(rs, "recorded_at"), Sql.instant(rs, "original_at"), rs.getString("incident_ref")))
          .single();
      if (flagged.sequence() <= after || flagged.sequence() > upTo) continue;
      Map<String, Object> evidence = entryEvidence(pair.position().facility(), pair.position().zone(), pair.position().sku(), flagged.quantity(),
          flagged.document(), flagged.actor());
      evidence.put("transactions", List.of(pair.originalTransactionId(), pair.duplicateTransactionId()));
      evidence.put("secondsApart", Duration.between(flagged.originalAt(), flagged.occurred()).toSeconds());
      if (flagged.incident() != null) evidence.put("incidentRef", flagged.incident());
      alerts.once(organization, Rule.DUPLICATE_ENTRY, Rule.DUPLICATE_ENTRY.severity(), pair.duplicateTransactionId(), flagged.occurred(),
          flagged.recorded(), 2, evidence);
    }
  }

  private static Map<String, Object> entryEvidence(String facility, String zone, String sku, int quantity, String document, String actor) {
    Map<String, Object> evidence = new LinkedHashMap<>();
    evidence.put("facility", facility);
    evidence.put("zone", zone);
    evidence.put("sku", sku);
    evidence.put("quantity", quantity);
    if (document != null) evidence.put("documentRef", document);
    // The name the source system gave. It is not a verified identity.
    if (actor != null) evidence.put("reportedActor", actor);
    return evidence;
  }

  /** @param since for each source that just removed stock, the earliest new removal */
  private void writeDowns(UUID organization, Map<String, Instant> since) {
    Duration window = Rule.REPEATED_WRITE_DOWNS.window();
    since.forEach((actor, earliest) -> {
      var latest = alerts.latest(organization, Rule.REPEATED_WRITE_DOWNS, actor).orElse(null);
      Instant start = earliest.minus(window);
      if (latest != null && latest.open() && latest.firstActivityAt().isBefore(start)) start = latest.firstActivityAt();
      Instant from = start;
      record Removal(String transaction, int quantity, Instant occurred, Instant recorded) {}
      List<Burst.Moment> moments = jdbc.sql("""
              select transaction_id, quantity, occurred_at, recorded_at from inventory_event
              where organization_id = :org and event_type = 'adjustment' and quantity < 0 and reported_actor = :actor and occurred_at >= :from
              order by occurred_at, sequence""")
          .param("org", organization).param("actor", actor).param("from", Sql.timestamp(from))
          .query((rs, n) -> new Removal(rs.getString("transaction_id"), rs.getInt("quantity"), Sql.instant(rs, "occurred_at"),
              Sql.instant(rs, "recorded_at")))
          .list().stream()
          .map(r -> new Burst.Moment(r.occurred(), r.occurred(), r.recorded(), r.recorded(), 1,
              Map.of("record", r.transaction(), "quantity", Integer.toString(r.quantity()))))
          .toList();
      repeated(organization, Rule.REPEATED_WRITE_DOWNS, actor, moments, from, found -> {
        Map<String, Object> evidence = evidence(found, Map.of("reportedActor", actor));
        evidence.put("transactions", distinct(found.moments(), "record"));
        evidence.put("totalUnits", found.moments().stream().mapToInt(m -> Integer.parseInt(m.facts().get("quantity"))).sum());
        return evidence;
      });
    });
  }
}
