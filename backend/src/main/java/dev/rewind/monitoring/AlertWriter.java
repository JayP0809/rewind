package dev.rewind.monitoring;

import dev.rewind.catalog.Sql;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** Stores what the rules find. Every method runs inside the scanner's transaction. */
@Component
@RequiresDatabase
class AlertWriter {

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final Logger log = LoggerFactory.getLogger(AlertWriter.class);

  /** The latest alert about one subject. */
  record Existing(UUID id, boolean open, Instant firstActivityAt, Instant coveredUntil, int occurrences) {}

  private final JdbcClient jdbc;
  private final MonitoringProperties properties;

  AlertWriter(JdbcClient jdbc, MonitoringProperties properties) {
    this.jdbc = jdbc;
    this.properties = properties;
  }

  Optional<Existing> latest(UUID organization, Rule rule, String subject) {
    return jdbc.sql("""
            select id, status, first_activity_at, covered_until, occurrences from security_alert
            where organization_id is not distinct from cast(:org as uuid) and rule = :rule and subject_key = :subject
            order by (status = 'open') desc, detected_at desc limit 1""")
        .param("org", organization).param("rule", rule.name()).param("subject", subject)
        .query((rs, n) -> new Existing(rs.getObject("id", UUID.class), "open".equals(rs.getString("status")), Sql.instant(rs, "first_activity_at"),
            Sql.instant(rs, "covered_until"), rs.getInt("occurrences")))
        .optional();
  }

  void open(UUID organization, Rule rule, Rule.Severity severity, String subject, Instant first, Instant last, Instant coveredUntil, int occurrences,
      Map<String, ?> evidence) {
    if (organization != null && jdbc.sql("select count(*) from security_alert where organization_id = ? and status = 'open'").param(organization)
        .query(Long.class).single() >= properties.maxOpenAlerts()) {
      log.warn("open alert limit reached for a workspace; a {} finding was not recorded", rule);
      return;
    }
    jdbc.sql("""
            insert into security_alert (organization_id, rule, severity, subject_key, first_activity_at, last_activity_at, covered_until, occurrences, evidence)
            values (:org, :rule, :severity, :subject, :first, :last, :covered, :occurrences, cast(:evidence as jsonb))""")
        .param("org", organization).param("rule", rule.name()).param("severity", severity.dbValue()).param("subject", subject)
        .param("first", Sql.timestamp(first)).param("last", Sql.timestamp(last)).param("covered", Sql.timestamp(coveredUntil))
        .param("occurrences", occurrences).param("evidence", JSON.writeValueAsString(evidence)).update();
  }

  void extend(UUID id, Instant last, Instant coveredUntil, int occurrences, Map<String, ?> evidence) {
    jdbc.sql("""
            update security_alert set last_activity_at = greatest(last_activity_at, :last), covered_until = greatest(covered_until, :covered),
              occurrences = :occurrences, evidence = cast(:evidence as jsonb) where id = :id and status = 'open'""")
        .param("id", id).param("last", Sql.timestamp(last)).param("covered", Sql.timestamp(coveredUntil)).param("occurrences", occurrences)
        .param("evidence", JSON.writeValueAsString(evidence)).update();
  }

  /** Opens one alert for a single record, unless that record was already reported, resolved or not. */
  void once(UUID organization, Rule rule, Rule.Severity severity, String subject, Instant at, Instant recordedAt, int occurrences, Map<String, ?> evidence) {
    if (latest(organization, rule, subject).isEmpty()) open(organization, rule, severity, subject, at, at, recordedAt, occurrences, evidence);
  }

  /** Resolves open alerts whose flagged entry has since been corrected in the ledger. */
  void resolveCorrected(UUID organization) {
    jdbc.sql("""
            update security_alert a set status = 'resolved', resolution = 'corrected', resolved_at = clock_timestamp()
            where a.organization_id = :org and a.status = 'open' and a.rule in ('DUPLICATE_ENTRY', 'LARGE_ADJUSTMENT')
              and exists (select 1 from inventory_event e
                          join inventory_event c on c.organization_id = e.organization_id and c.compensates_event_id = e.id
                          where e.organization_id = a.organization_id and e.transaction_id = a.subject_key)""")
        .param("org", organization).update();
  }

  List<Existing> openAlerts(UUID organization, Rule rule) {
    return jdbc.sql("""
            select id, status, first_activity_at, covered_until, occurrences from security_alert
            where organization_id is not distinct from cast(:org as uuid) and rule = :rule and status = 'open'""")
        .param("org", organization).param("rule", rule.name())
        .query((rs, n) -> new Existing(rs.getObject("id", UUID.class), true, Sql.instant(rs, "first_activity_at"), Sql.instant(rs, "covered_until"),
            rs.getInt("occurrences")))
        .list();
  }
}
