package dev.rewind.recovery;

import static dev.rewind.operation.TransactionCheckpoints.Point.BEFORE_AUDIT;
import static dev.rewind.operation.TransactionCheckpoints.Point.EFFECT_APPENDED;
import static dev.rewind.operation.TransactionCheckpoints.Point.STREAM_LOCKED;

import dev.rewind.access.Permission;
import dev.rewind.catalog.Sql;
import dev.rewind.ledger.InventoryEventStore;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.ledger.PositionHistory;
import dev.rewind.ledger.RecordedEvent;
import dev.rewind.ledger.StreamLock;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.Canonical;
import dev.rewind.operation.IdempotencyStore;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.OperationRunner;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.TransactionCheckpoints;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The authoritative recovery of a duplicate posting.
 *
 * <p>{@link #approve} is one READ COMMITTED transaction (see {@link OperationRunner}), in this
 * order: stream lock; idempotency lookup (a committed retry returns its result here, even if its
 * preview is no longer current); preview checks (exists, same organization and incident, same
 * digest, not expired); not already recovered; eligibility re-derived from current records; the
 * current plan digest equals the reviewed one (otherwise the preview is stale); missing evidence
 * acknowledged; compensation appended with its projection effect; ledger verification; recovery
 * record; idempotency record; two audit records. Any failure rolls back all of it. The partial
 * unique index on compensations and the recovery record's unique and foreign keys are the
 * database's final guard against a second compensation.
 */
@Service
@RequiresDatabase
public class RecoveryService {

  public static final String APPROVE = "recovery.approve";

  public record RecoveryHistoryEntry(UUID recoveryId, String incidentRef, String compensationTransactionId, long beforeQuantity, long afterQuantity,
      String evidenceState, String actorKind, String actorId, UUID correlationId, Instant approvedAt) {}

  private final OperationRunner runner;
  private final StreamLock streamLock;
  private final IdempotencyStore idempotency;
  private final RecoveryRecords records;
  private final RecoveryAssessor assessor;
  private final RecoveryVerifier verifier;
  private final InventoryEventStore store;
  private final PositionHistory history;
  private final AuditLog audit;
  private final TransactionCheckpoints checkpoints;
  private final JdbcClient jdbc;

  RecoveryService(OperationRunner runner, StreamLock streamLock, IdempotencyStore idempotency, RecoveryRecords records, RecoveryAssessor assessor,
      RecoveryVerifier verifier, InventoryEventStore store, PositionHistory history, AuditLog audit, TransactionCheckpoints checkpoints, JdbcClient jdbc) {
    this.runner = runner;
    this.streamLock = streamLock;
    this.idempotency = idempotency;
    this.records = records;
    this.assessor = assessor;
    this.verifier = verifier;
    this.store = store;
    this.history = history;
    this.audit = audit;
    this.checkpoints = checkpoints;
    this.jdbc = jdbc;
  }

  /** Read-only eligibility of one incident. */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public RecoveryAssessment assess(OrganizationContext org, String incidentRef) {
    return assessor.assess(org, incidentRef).view();
  }

  public RecoveryOutcome approve(OperationContext ctx, RecoveryApproval approval) {
    Map<String, Object> request = new LinkedHashMap<>(approval.canonical());
    request.put("actor", ctx.actor().toString());
    String fingerprint = Canonical.fingerprint(APPROVE, request);
    String key = approval.idempotencyKey();
    return runner.run(ctx, Permission.RECOVERY_APPROVE, APPROVE, key, approval.incidentRef(), () -> {
      OrganizationContext org = ctx.organization();
      streamLock.lock(org);
      checkpoints.reached(STREAM_LOCKED, ctx, APPROVE);
      var stored = idempotency.find(ctx, APPROVE, key);
      if (stored.isPresent()) return idempotency.replay(stored.get(), fingerprint, RecoveryOutcome.class, key).asReplay();

      RecoveryRecords.PreviewRow preview = records.preview(approval.previewId())
          .orElseThrow(() -> new OperationRejectedException(RejectionReason.INVALID_PREVIEW, "No such preview", Map.of("previewId", approval.previewId())));
      if (!preview.organizationId().equals(org.organizationId())) {
        throw new OperationRejectedException(RejectionReason.CROSS_ORGANIZATION, "The preview belongs to another organization",
            Map.of("previewId", approval.previewId()));
      }
      long incidentId = jdbc.sql("select id from incident where organization_id = ? and incident_ref = ?")
          .params(org.organizationId(), approval.incidentRef()).query(Long.class).optional()
          .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No incident " + approval.incidentRef() + " in this organization"));
      if (preview.incidentId() != incidentId) {
        throw new OperationRejectedException(RejectionReason.INVALID_PREVIEW, "The preview is for another incident", Map.of("previewId", approval.previewId()));
      }
      if (!preview.planDigest().equals(approval.reviewedPlanDigest())) {
        throw new OperationRejectedException(RejectionReason.INVALID_PREVIEW, "The reviewed plan does not match the issued preview",
            Map.of("previewId", approval.previewId()));
      }
      if (records.recoveryForIncident(org, incidentId).isPresent()) {
        throw new OperationRejectedException(RejectionReason.ALREADY_RECOVERED, approval.incidentRef() + " was already recovered");
      }
      if (preview.expired()) {
        throw new OperationRejectedException(RejectionReason.STALE_PREVIEW, "The preview expired at " + preview.expiresAt(),
            Map.of("previewId", approval.previewId(), "cause", "expired"));
      }
      RecoveryAssessor.Assessed current = assessor.assess(org, approval.incidentRef());
      RecoveryAssessment now = current.view();
      if (now.eligibility() == RecoveryEligibility.ALREADY_RECOVERED) {
        throw new OperationRejectedException(RejectionReason.ALREADY_RECOVERED, approval.incidentRef() + " was already compensated by " + now.compensationTransactionId());
      }
      if (!now.approvable()) {
        throw new OperationRejectedException(RejectionReason.INELIGIBLE, approval.incidentRef() + " is " + now.eligibility() + ": " + now.reason(),
            Map.of("eligibility", now.eligibility()));
      }
      if (!now.planDigest().equals(preview.planDigest())) {
        throw new OperationRejectedException(RejectionReason.STALE_PREVIEW, "The state the preview was computed from has changed",
            Map.of("previewId", approval.previewId(), "cause", "state_changed", "reviewedPositionVersion", preview.positionVersion(),
                "currentPositionVersion", now.positionVersion(), "reviewedEvidenceThrough", preview.evidenceThroughCountId(),
                "currentEvidenceThrough", current.evidence().throughCountId()));
      }
      boolean missing = now.evidence().state() == Evidence.State.MISSING;
      if (missing && !approval.acknowledgeMissingEvidence()) {
        throw new OperationRejectedException(RejectionReason.EVIDENCE_NOT_ACKNOWLEDGED,
            "No SKU-level count supports this correction; the approval must acknowledge that");
      }

      RecordedEvent compensation = store.append(org, NewInventoryEvent.compensation(now.proposedTransactionId(), now.flaggedTransactionId(), now.position(),
          now.compensationQuantity(), "RCV-" + approval.incidentRef(), history.serverTime(), ctx.actor().toString()));
      checkpoints.reached(EFFECT_APPENDED, ctx, APPROVE);
      Map<String, Boolean> verification = verifier.ledgerChecks(org, preview, compensation.id());
      if (verification.containsValue(false)) {
        throw new OperationRejectedException(RejectionReason.INTEGRITY_FAILURE, "Verification failed; the recovery was rolled back", Map.of("verification", verification));
      }
      record Saved(UUID id, Instant approvedAt) {}
      Saved saved = jdbc.sql("""
              insert into recovery_record (organization_id, incident_id, preview_id, flagged_event_id, compensation_event_id, before_quantity, after_quantity,
                                           evidence_state, evidence_acknowledged, verification, actor_kind, actor_id, correlation_id)
              values (:org, :incident, :preview, :flagged, :compensation, :before, :after, :evidence, :ack, cast(:verification as jsonb), :actorKind, :actorId, :correlation)
              returning id, approved_at""")
          .param("org", org.organizationId()).param("incident", incidentId).param("preview", preview.id()).param("flagged", preview.flaggedEventId())
          .param("compensation", compensation.id()).param("before", preview.beforeQuantity()).param("after", preview.afterQuantity())
          .param("evidence", now.evidence().dbValue()).param("ack", approval.acknowledgeMissingEvidence() && missing)
          .param("verification", Canonical.json(verification)).param("actorKind", ctx.actor().kind().dbValue()).param("actorId", ctx.actor().id())
          .param("correlation", ctx.correlationId())
          .query((rs, n) -> new Saved(rs.getObject("id", UUID.class), Sql.instant(rs, "approved_at"))).single();
      RecoveryOutcome outcome = new RecoveryOutcome(saved.id(), approval.incidentRef(), preview.id(), compensation.transactionId(), compensation.sequence(),
          preview.beforeQuantity(), preview.afterQuantity(), now.evidence().dbValue(), approval.acknowledgeMissingEvidence() && missing, verification,
          saved.approvedAt(), false);
      idempotency.save(ctx, APPROVE, key, fingerprint, outcome, compensation.id(), saved.id());
      checkpoints.reached(BEFORE_AUDIT, ctx, APPROVE);
      Map<String, Object> approved = new LinkedHashMap<>();
      approved.put("incident", approval.incidentRef());
      approved.put("previewId", preview.id());
      approved.put("planDigest", preview.planDigest());
      approved.put("positionVersion", preview.positionVersion());
      approved.put("before", preview.beforeQuantity());
      approved.put("after", preview.afterQuantity());
      approved.put("evidenceState", now.evidence().dbValue());
      approved.put("evidenceAcknowledged", approval.acknowledgeMissingEvidence() && missing);
      audit.append(ctx, AuditLog.Action.RECOVERY_APPROVED, key, null, saved.id(), incidentId, approved);
      Map<String, Object> created = new LinkedHashMap<>();
      created.put("transactionId", compensation.transactionId());
      created.put("compensates", now.flaggedTransactionId());
      created.put("quantity", compensation.quantity());
      created.put("sequence", compensation.sequence());
      created.put("position", now.position().toString());
      audit.append(ctx, AuditLog.Action.COMPENSATION_CREATED, key, compensation.id(), saved.id(), incidentId, created);
      return outcome;
    });
  }

  @Transactional(readOnly = true)
  public List<RecoveryHistoryEntry> history(OrganizationContext org) {
    return jdbc.sql("""
            select r.id, i.incident_ref, e.transaction_id, r.before_quantity, r.after_quantity, r.evidence_state, r.actor_kind, r.actor_id, r.correlation_id, r.approved_at
            from recovery_record r
            join incident i on i.organization_id = r.organization_id and i.id = r.incident_id
            join inventory_event e on e.organization_id = r.organization_id and e.id = r.compensation_event_id
            where r.organization_id = ? order by r.approved_at, r.id""")
        .param(org.organizationId())
        .query((rs, n) -> new RecoveryHistoryEntry(rs.getObject("id", UUID.class), rs.getString("incident_ref"), rs.getString("transaction_id"),
            rs.getLong("before_quantity"), rs.getLong("after_quantity"), rs.getString("evidence_state"), rs.getString("actor_kind"), rs.getString("actor_id"),
            rs.getObject("correlation_id", UUID.class), Sql.instant(rs, "approved_at")))
        .list();
  }
}
