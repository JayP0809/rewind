package dev.rewind.recovery;

import dev.rewind.catalog.Sql;
import dev.rewind.ledger.PositionHistory;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Verifies an applied recovery against persisted records only. */
@Component
@RequiresDatabase
public class RecoveryVerifier {

  private final JdbcClient jdbc;
  private final RecoveryRecords records;
  private final PositionHistory history;

  RecoveryVerifier(JdbcClient jdbc, RecoveryRecords records, PositionHistory history) {
    this.jdbc = jdbc;
    this.records = records;
    this.history = history;
  }

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public RecoveryVerification verify(OrganizationContext org, String incidentRef) {
    long incidentId = jdbc.sql("select id from incident where organization_id = ? and incident_ref = ?").params(org.organizationId(), incidentRef)
        .query(Long.class).optional()
        .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No incident " + incidentRef + " in this organization"));
    RecoveryRecords.RecoveryRow r = records.recoveryForIncident(org, incidentId)
        .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No recovery of " + incidentRef + " in this organization"));
    RecoveryRecords.PreviewRow p = records.preview(r.previewId()).orElseThrow();
    List<RecoveryVerification.Check> checks = new ArrayList<>();
    ledgerChecks(org, p, r.compensationEventId()).forEach((code, passed) -> checks.add(new RecoveryVerification.Check(code, passed, null)));
    long linked = jdbc.sql("select count(*) from inventory_event where organization_id = ? and id = ? and compensates_event_id = ?")
        .params(org.organizationId(), r.compensationEventId(), r.flaggedEventId()).query(Long.class).single();
    checks.add(new RecoveryVerification.Check("recordReferencesCompensation", linked == 1 && r.flaggedEventId() == p.flaggedEventId(),
        "The recovery record names the committed compensation of the flagged event"));
    Map<String, Long> audit = new LinkedHashMap<>();
    jdbc.sql("select action, count(*) as n from audit_event where organization_id = ? and recovery_id = ? group by action")
        .params(org.organizationId(), r.id()).query((rs, n) -> audit.put(rs.getString("action"), rs.getLong("n"))).list();
    long compensationAudits = jdbc.sql("select count(*) from audit_event where organization_id = ? and recovery_id = ? and action = 'recovery.compensation_created' and event_id = ?")
        .params(org.organizationId(), r.id(), r.compensationEventId()).query(Long.class).single();
    checks.add(new RecoveryVerification.Check("auditRecorded",
        Long.valueOf(1).equals(audit.get("recovery.approved")) && compensationAudits == 1 && audit.size() == 2,
        "One approval and one compensation audit record reference this recovery"));
    String ref = jdbc.sql("select incident_ref from incident where id = ?").param(incidentId).query(String.class).single();
    return new RecoveryVerification(r.id(), ref, List.copyOf(checks), physical(org, p, r.compensationEventId()));
  }

  /**
   * The ledger part of verification, also run inside the approval transaction before anything
   * else is written: if any check fails there, the recovery rolls back.
   */
  @Transactional(propagation = Propagation.MANDATORY)
  Map<String, Boolean> ledgerChecks(OrganizationContext org, RecoveryRecords.PreviewRow p, long compensationEventId) {
    Map<String, Boolean> out = new LinkedHashMap<>();
    record Comp(long sequence, int quantity) {}
    Comp comp = jdbc.sql("select sequence, quantity from inventory_event where organization_id = ? and id = ?")
        .params(org.organizationId(), compensationEventId).query((rs, n) -> new Comp(rs.getLong("sequence"), rs.getInt("quantity"))).single();
    int flaggedQuantity = jdbc.sql("select quantity from inventory_event where organization_id = ? and id = ?")
        .params(org.organizationId(), p.flaggedEventId()).query(Integer.class).single();
    long compensations = jdbc.sql("select count(*) from inventory_event where organization_id = ? and compensates_event_id = ?")
        .params(org.organizationId(), p.flaggedEventId()).query(Long.class).single();
    out.put("exactlyOneCompensation", compensations == 1);
    out.put("quantityNegatesFlagged", comp.quantity() == -flaggedQuantity && comp.quantity() == p.compensationQuantity());
    // Original, flagged and every later posting known at review time are byte-for-byte what was reviewed.
    out.put("historyPreserved", records.historyDigest(org, p.positionId(), p.positionVersion()).equals(p.historyDigest()));
    out.put("recordedStatesPreserved", p.beforeQuantity() == nz(history.through(org, p.positionId(), comp.sequence() - 1).balance())
        && p.afterQuantity() == nz(history.through(org, p.positionId(), comp.sequence()).balance()));
    out.put("projectionMatchesReplay", projectionMatches(org, p.positionId()));
    long zoneId = jdbc.sql("select zone_id from inventory_position where organization_id = ? and id = ?").params(org.organizationId(), p.positionId())
        .query(Long.class).single();
    out.put("observationsPreserved", records.evidenceDigest(org, zoneId, p.evidenceThroughCountId()).equals(p.evidenceDigest()));
    return out;
  }

  private static long nz(Long v) {
    return v == null ? Long.MIN_VALUE : v;
  }

  private boolean projectionMatches(OrganizationContext org, long positionId) {
    PositionHistory.State replay = history.current(org, positionId);
    record Row(Long opening, long net, long last, long count) {}
    Optional<Row> row = jdbc.sql("select opening_quantity, net_change, last_sequence, event_count from inventory_balance where organization_id = ? and position_id = ?")
        .params(org.organizationId(), positionId)
        .query((rs, n) -> new Row(Sql.nullableLong(rs, "opening_quantity"), rs.getLong("net_change"), rs.getLong("last_sequence"), rs.getLong("event_count")))
        .optional();
    return row.isPresent() && java.util.Objects.equals(row.get().opening(), replay.opening()) && row.get().net() == replay.netChange()
        && row.get().last() == replay.version() && row.get().count() == replay.eventCount();
  }

  private RecoveryVerification.Physical physical(OrganizationContext org, RecoveryRecords.PreviewRow p, long compensationEventId) {
    record Count(String ref, Instant observedAt, long counted) {}
    Optional<Count> latest = jdbc.sql("""
            select c.count_ref, c.observed_at, c.counted_quantity from physical_count c
            join inventory_position ip on ip.organization_id = c.organization_id and ip.zone_id = c.zone_id and ip.product_id = c.product_id
            where c.organization_id = ? and ip.id = ? and c.scope = 'position' order by c.observed_at desc, c.id desc limit 1""")
        .params(org.organizationId(), p.positionId())
        .query((rs, n) -> new Count(rs.getString("count_ref"), Sql.instant(rs, "observed_at"), rs.getLong("counted_quantity"))).optional();
    if (latest.isEmpty()) {
      return new RecoveryVerification.Physical(RecoveryVerification.Reconciliation.NOT_AVAILABLE, null, null, null, null, null, 0,
          "No SKU-level count of this position exists, and zone counts cannot be attributed to one SKU. The ledger was corrected; "
              + "the physical stock has not been independently verified.");
    }
    Count c = latest.get();
    Long recorded = history.recordedBy(org, p.positionId(), c.observedAt()).balance();
    // Read with later compensations: a compensation recorded after the count that neutralizes an event recorded by then.
    long laterCompensations = jdbc.sql("""
            select coalesce(sum(comp.quantity), 0) from inventory_event comp
            join inventory_event t on t.organization_id = comp.organization_id and t.id = comp.compensates_event_id
            where comp.organization_id = ? and comp.position_id = ? and comp.recorded_at > ? and t.recorded_at <= ?""")
        .params(org.organizationId(), p.positionId(), Sql.timestamp(c.observedAt()), Sql.timestamp(c.observedAt())).query(Long.class).single();
    Long corrected = recorded == null ? null : recorded + laterCompensations;
    long since = jdbc.sql("select count(*) from inventory_event where organization_id = ? and position_id = ? and recorded_at > ? and id <> ?")
        .params(org.organizationId(), p.positionId(), Sql.timestamp(c.observedAt()), compensationEventId).query(Long.class).single();
    Long remaining = corrected == null ? null : c.counted() - corrected;
    return new RecoveryVerification.Physical(RecoveryVerification.Reconciliation.AT_COUNT_TIME, c.ref(), c.observedAt(), c.counted(), corrected, remaining, since,
        "At " + c.observedAt() + " count " + c.ref() + " differed from the corrected ledger by " + remaining + ". " + since
            + " postings were recorded after it, so the present physical stock has not been independently verified.");
  }
}
