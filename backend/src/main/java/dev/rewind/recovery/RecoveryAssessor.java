package dev.rewind.recovery;

import static dev.rewind.recovery.RecoveryCheck.Code.COMPENSATION_ID_AVAILABLE;
import static dev.rewind.recovery.RecoveryCheck.Code.DETECTOR_CONFIRMS;
import static dev.rewind.recovery.RecoveryCheck.Code.DUPLICATE_SHAPE;
import static dev.rewind.recovery.RecoveryCheck.Code.NOT_COMPENSATED;
import static dev.rewind.recovery.RecoveryCheck.Code.OPENING_KNOWN;
import static dev.rewind.recovery.RecoveryCheck.Code.PHYSICAL_EVIDENCE;
import static dev.rewind.recovery.RecoveryCheck.Code.RESULT_NOT_NEGATIVE;
import static dev.rewind.recovery.RecoveryCheck.Code.SAME_POSITION;

import dev.rewind.catalog.PositionRef;
import dev.rewind.catalog.Sql;
import dev.rewind.ledger.PositionHistory;
import dev.rewind.operation.Canonical;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Evaluates the supported correction (one compensation that exactly negates a duplicated
 * movement on the same position) against the current persisted state. Used by the read-only
 * assessment, by preview creation and, under the stream lock, by approval.
 */
@Component
@RequiresDatabase
class RecoveryAssessor {

  static final List<String> BASE_LIMITATIONS = List.of(
      "Only the duplicate-posting correction is supported: one compensation that exactly negates the flagged movement on the same position. "
          + "Linked transfers, faulty batches and interrupted workflows are not corrected.",
      "Over the API the approver is the signed-in person. Local development and automated tests record a labelled non-user identity instead.",
      "A physical count shows stock at its own time only. Recovery corrects the ledger; it does not verify the present physical inventory.");

  private static final Pattern BUSINESS_ID = Pattern.compile("^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$");

  record EventRow(long id, long sequence, String transactionId, String type, long positionId, int quantity, String documentRef, Instant occurredAt) {}

  record IncidentRow(long id, String ref, String kind, long positionId, long zoneId, long productId, PositionRef position) {}

  /** The public assessment plus the internal identifiers approval needs. */
  record Assessed(RecoveryAssessment view, IncidentRow incident, EventRow original, EventRow flagged, Long beforeQuantity,
      RecoveryRecords.EvidenceSnapshot evidence, String historyDigest) {}

  private final JdbcClient jdbc;
  private final PositionHistory history;
  private final DuplicatePostingDetector detector;
  private final RecoveryRecords records;

  RecoveryAssessor(JdbcClient jdbc, PositionHistory history, DuplicatePostingDetector detector, RecoveryRecords records) {
    this.jdbc = jdbc;
    this.history = history;
    this.detector = detector;
    this.records = records;
  }

  @Transactional(propagation = Propagation.MANDATORY)
  Assessed assess(OrganizationContext org, String incidentRef) {
    IncidentRow incident = incident(org, incidentRef)
        .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No incident " + incidentRef + " in this organization",
            Map.of("incident", String.valueOf(incidentRef))));
    if (!"duplicate_posting".equals(incident.kind())) {
      throw new OperationRejectedException(RejectionReason.UNSUPPORTED, "Only duplicate postings can be recovered", Map.of("kind", incident.kind()));
    }
    long streamSequence = jdbc.sql("select last_sequence from event_stream where organization_id = ?").param(org.organizationId()).query(Long.class).single();
    EventRow original = linked(org, incident.id(), "original").orElse(null);
    EventRow flagged = linked(org, incident.id(), "flagged").orElse(null);
    List<String> limitations = new ArrayList<>(BASE_LIMITATIONS);
    if (original == null || flagged == null) {
      var view = new RecoveryAssessment(incident.ref(), RecoveryEligibility.RECORDS_MISSING, "The original or flagged event is missing.", List.of(),
          incident.position(), original == null ? null : original.transactionId(), flagged == null ? null : flagged.transactionId(), null, 0,
          streamSequence, null, null, null, null, List.of(), null, null, null, limitations);
      return new Assessed(view, incident, original, flagged, null, null, null);
    }

    PositionHistory.State state = history.current(org, incident.positionId());
    Long before = state.balance();
    int compensationQuantity = -flagged.quantity();
    Long after = before == null ? null : before + compensationQuantity;
    String proposedId = compensationId(flagged.transactionId());
    Optional<String> compensation = jdbc.sql("select transaction_id from inventory_event where organization_id = ? and compensates_event_id = ?")
        .params(org.organizationId(), flagged.id()).query(String.class).optional();

    List<RecoveryCheck> checks = new ArrayList<>();
    checks.add(RecoveryCheck.of(SAME_POSITION, original.positionId() == incident.positionId() && flagged.positionId() == incident.positionId(),
        "Incident, original and flagged event concern " + incident.position()));
    boolean shape = movement(original) && movement(flagged) && original.type().equals(flagged.type()) && Objects.equals(original.documentRef(), flagged.documentRef())
        && original.quantity() == flagged.quantity() && original.sequence() < flagged.sequence() && !original.occurredAt().isAfter(flagged.occurredAt());
    checks.add(RecoveryCheck.of(DUPLICATE_SHAPE, shape, "Same " + flagged.type() + " of document " + flagged.documentRef() + " for " + flagged.quantity()
        + " units, " + original.transactionId() + " first"));
    boolean detected = detector.confirms(org, incident.positionId(), original.id(), flagged.id());
    checks.add(RecoveryCheck.of(DETECTOR_CONFIRMS, detected || compensation.isPresent(),
        detected ? "The duplicate rule pairs these two events" : "The duplicate rule does not pair these two events"));
    checks.add(RecoveryCheck.of(OPENING_KNOWN, before != null, before != null ? "Opening balance " + state.opening() : "No opening balance is recorded"));
    checks.add(RecoveryCheck.of(NOT_COMPENSATED, compensation.isEmpty(), compensation.map(c -> c + " already compensates it").orElse("Not compensated")));
    boolean idUsable = proposedId != null && jdbc.sql("select count(*) from inventory_event where organization_id = ? and transaction_id = ?")
        .params(org.organizationId(), proposedId).query(Long.class).single() == 0;
    checks.add(RecoveryCheck.of(COMPENSATION_ID_AVAILABLE, idUsable, proposedId == null ? "No valid id can be derived" : proposedId + (idUsable ? " is unused" : " is already used")));
    checks.add(after == null ? new RecoveryCheck(RESULT_NOT_NEGATIVE, RecoveryCheck.Outcome.NOT_EVALUATED, "Unknown without an opening balance")
        : RecoveryCheck.of(RESULT_NOT_NEGATIVE, after >= 0, "Corrected balance " + after));

    Evidence evidence = evidence(org, incident, flagged);
    checks.add(new RecoveryCheck(PHYSICAL_EVIDENCE, switch (evidence.state()) {
      case CORROBORATES -> RecoveryCheck.Outcome.PASSED;
      case CONTRADICTS -> RecoveryCheck.Outcome.FAILED;
      case MISSING -> RecoveryCheck.Outcome.NOT_EVALUATED;
    }, evidence.detail()));
    if (evidence.state() == Evidence.State.MISSING) {
      limitations.add(0, "No SKU-level count of this position was recorded after the flagged event. Zone counts are context only. "
          + "Approval must explicitly acknowledge the missing evidence.");
    }

    List<String> preserved = jdbc.sql("""
            select transaction_id from inventory_event
            where organization_id = ? and position_id = ? and sequence > ? and event_type <> 'compensation' order by sequence""")
        .params(org.organizationId(), incident.positionId(), flagged.sequence()).query(String.class).list();

    RecoveryEligibility eligibility;
    String reason;
    List<RecoveryCheck> failed = checks.stream().filter(c -> c.code() != PHYSICAL_EVIDENCE && !c.passed()).toList();
    if (compensation.isPresent()) {
      eligibility = RecoveryEligibility.ALREADY_RECOVERED;
      reason = compensation.get() + " neutralized " + flagged.transactionId() + ". Both stay in history.";
    } else if (!failed.isEmpty()) {
      eligibility = RecoveryEligibility.NOT_ELIGIBLE;
      reason = "Failed or not evaluable: " + failed.stream().map(c -> c.code().name()).toList();
    } else if (evidence.state() == Evidence.State.CONTRADICTS) {
      eligibility = RecoveryEligibility.NEEDS_REVIEW;
      reason = "A SKU-level count contradicts the duplicate; approval is withheld until the evidence agrees.";
    } else {
      eligibility = RecoveryEligibility.ELIGIBLE;
      reason = evidence.state() == Evidence.State.CORROBORATES ? "Every check passes and a SKU-level count corroborates the duplicate."
          : "Every check passes. No SKU-level count exists since the flagged event.";
    }

    RecoveryRecords.EvidenceSnapshot snapshot = records.evidence(org, incident.zoneId());
    String historyDigest = records.historyDigest(org, incident.positionId(), state.version());
    String planDigest = null;
    if (eligibility == RecoveryEligibility.ELIGIBLE) {
      Map<String, Object> plan = new LinkedHashMap<>();
      plan.put("schema", 1);
      plan.put("organization", org.organizationId());
      plan.put("incident", incident.ref());
      plan.put("position", incident.position().toString());
      plan.put("original", original.transactionId());
      plan.put("flagged", flagged.transactionId());
      plan.put("positionVersion", state.version());
      plan.put("proposedTransactionId", proposedId);
      plan.put("compensationQuantity", compensationQuantity);
      plan.put("before", before);
      plan.put("after", after);
      plan.put("preserved", preserved);
      plan.put("evidenceState", evidence.state());
      plan.put("evidenceThroughCountId", snapshot.throughCountId());
      plan.put("evidenceDigest", snapshot.digest());
      plan.put("historyDigest", historyDigest);
      planDigest = Canonical.digest(plan);
    }
    var view = new RecoveryAssessment(incident.ref(), eligibility, reason, List.copyOf(checks), incident.position(), original.transactionId(),
        flagged.transactionId(), flagged.quantity(), state.version(), streamSequence, proposedId, compensationQuantity, before, after, preserved, evidence,
        compensation.orElse(null), planDigest, List.copyOf(limitations));
    return new Assessed(view, incident, original, flagged, before, snapshot, historyDigest);
  }

  /** TX-88214 becomes TX-C88214 (the demo's rule); any other id gets a C- prefix. */
  static String compensationId(String flagged) {
    String id = flagged.startsWith("TX-") ? "TX-C" + flagged.substring(3) : "C-" + flagged;
    return id.length() <= 64 && BUSINESS_ID.matcher(id).matches() ? id : null;
  }

  private static boolean movement(EventRow e) {
    return !e.type().equals("opening_balance") && !e.type().equals("compensation");
  }

  private Evidence evidence(OrganizationContext org, IncidentRow incident, EventRow flagged) {
    List<Evidence.ZoneCount> zoneCounts = jdbc.sql("""
            select c.count_ref, c.observed_at, c.counted_quantity from physical_count c
            where c.organization_id = ? and c.zone_id = ? and c.scope = 'zone' and c.observed_at > ? order by c.observed_at, c.id""")
        .params(org.organizationId(), incident.zoneId(), Sql.timestamp(flagged.occurredAt()))
        .query((rs, n) -> {
          Instant observed = Sql.instant(rs, "observed_at");
          long counted = rs.getLong("counted_quantity");
          Long total = zoneTotalRecordedBy(org, incident.zoneId(), observed);
          return new Evidence.ZoneCount(rs.getString("count_ref"), observed, counted, total, total == null ? null : counted - total);
        }).list();
    record SkuCount(String ref, Instant observedAt, long counted) {}
    Optional<SkuCount> count = jdbc.sql("""
            select count_ref, observed_at, counted_quantity from physical_count
            where organization_id = ? and scope = 'position' and zone_id = ? and product_id = ? and observed_at > ?
            order by observed_at, id limit 1""")
        .params(org.organizationId(), incident.zoneId(), incident.productId(), Sql.timestamp(flagged.occurredAt()))
        .query((rs, n) -> new SkuCount(rs.getString("count_ref"), Sql.instant(rs, "observed_at"), rs.getLong("counted_quantity"))).optional();
    if (count.isEmpty()) {
      return new Evidence(Evidence.State.MISSING, "No SKU-level count of " + incident.position() + " since " + flagged.transactionId(), null, null, null,
          null, zoneCounts);
    }
    SkuCount c = count.get();
    Long recorded = history.recordedBy(org, incident.positionId(), c.observedAt()).balance();
    if (recorded == null) {
      return new Evidence(Evidence.State.MISSING, "Count " + c.ref() + " cannot be compared: no opening balance", c.ref(), c.observedAt(), null, null, zoneCounts);
    }
    boolean compensatedBeforeCount = jdbc.sql("""
            select count(*) from inventory_event where organization_id = ? and compensates_event_id = ? and recorded_at <= ?""")
        .params(org.organizationId(), flagged.id(), Sql.timestamp(c.observedAt())).query(Long.class).single() > 0;
    long expected = compensatedBeforeCount ? 0 : -flagged.quantity();
    long variance = c.counted() - recorded;
    boolean agrees = variance == expected;
    return new Evidence(agrees ? Evidence.State.CORROBORATES : Evidence.State.CONTRADICTS,
        "Count " + c.ref() + " differs from the recorded ledger by " + variance + (agrees ? ", exactly the duplicated quantity" : ", expected " + expected),
        c.ref(), c.observedAt(), variance, expected, zoneCounts);
  }

  private Long zoneTotalRecordedBy(OrganizationContext org, long zoneId, Instant moment) {
    return jdbc.sql("""
            select case when bool_and(opening is not null) then sum(opening + net) end as total from (
              select max(e.quantity) filter (where e.event_type = 'opening_balance') as opening,
                     coalesce(sum(e.quantity) filter (where e.event_type <> 'opening_balance'), 0) as net
              from inventory_position p
              join inventory_event e on e.organization_id = p.organization_id and e.position_id = p.id and e.recorded_at <= ?
              where p.organization_id = ? and p.zone_id = ? group by p.id) x""")
        .params(Sql.timestamp(moment), org.organizationId(), zoneId)
        .query((rs, n) -> Sql.nullableLong(rs, "total")).list().getFirst(); // one row; its value may be null (unknown)
  }

  private Optional<IncidentRow> incident(OrganizationContext org, String ref) {
    return jdbc.sql("""
            select i.id, i.incident_ref, i.kind, i.position_id, p.zone_id, p.product_id, f.code as facility, z.code as zone, pr.sku
            from incident i join inventory_position p on p.organization_id = i.organization_id and p.id = i.position_id
            """ + Sql.POSITION_JOINS + """

            where i.organization_id = ? and i.incident_ref = ?""")
        .params(org.organizationId(), ref)
        .query((rs, n) -> new IncidentRow(rs.getLong("id"), rs.getString("incident_ref"), rs.getString("kind"), rs.getLong("position_id"),
            rs.getLong("zone_id"), rs.getLong("product_id"), Sql.position(rs)))
        .optional();
  }

  private Optional<EventRow> linked(OrganizationContext org, long incidentId, String role) {
    return jdbc.sql("""
            select e.id, e.sequence, e.transaction_id, e.event_type, e.position_id, e.quantity, e.document_ref, e.occurred_at
            from incident_event ie join inventory_event e on e.organization_id = ie.organization_id and e.id = ie.event_id
            where ie.organization_id = ? and ie.incident_id = ? and ie.role = ?""")
        .params(org.organizationId(), incidentId, role)
        .query((rs, n) -> new EventRow(rs.getLong("id"), rs.getLong("sequence"), rs.getString("transaction_id"), rs.getString("event_type"),
            rs.getLong("position_id"), rs.getInt("quantity"), rs.getString("document_ref"), Sql.instant(rs, "occurred_at")))
        .optional();
  }
}
