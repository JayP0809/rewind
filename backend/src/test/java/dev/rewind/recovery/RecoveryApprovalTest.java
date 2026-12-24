package dev.rewind.recovery;

import static dev.rewind.ledger.EventType.RECEIPT;
import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.history.Boundary;
import dev.rewind.history.InventoryReconstruction;
import dev.rewind.incident.IncidentRecord;
import dev.rewind.incident.NewIncident;
import dev.rewind.inventory.InventoryOperations;
import dev.rewind.inventory.MovementCommand;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.ledger.RecordedEvent;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.RejectionRecorder;
import dev.rewind.operation.TrustedActor;
import dev.rewind.organization.OrganizationContext;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** Approval semantics, one request at a time. Concurrent behavior: ConcurrentOperationsTest. */
class RecoveryApprovalTest extends RecoveryTestSupport {

  @Autowired AuditLog audit;
  @Autowired RejectionRecorder rejections;
  @Autowired InventoryReconstruction reconstruction;
  @Autowired InventoryOperations operations;

  @Test
  void anApprovedRecoveryAppendsOneCompensationAndRecordsEverythingAtomically() {
    OrganizationContext org = duplicateIncident();
    List<RecordedEvent> before = store.events(org, 0, Long.MAX_VALUE);
    RecoveryPreview p = preview(org);
    var ctx = OperationContext.of(org, APPROVER);
    RecoveryOutcome out = recovery.approve(ctx, approval("approve-INC-4471-a", p));

    assertThat(out.replayed()).isFalse();
    assertThat(out.compensationTransactionId()).isEqualTo("TX-C88214");
    assertThat(out.compensationSequence()).isEqualTo(before.size() + 1);
    assertThat(out.beforeQuantity()).isEqualTo(308);
    assertThat(out.afterQuantity()).isEqualTo(394);
    assertThat(out.evidenceState()).isEqualTo("missing");
    assertThat(out.evidenceAcknowledged()).isTrue();
    assertThat(out.verification()).hasSize(6).doesNotContainValue(false);

    RecordedEvent comp = store.find(org, "TX-C88214").orElseThrow();
    assertThat(comp.quantity()).isEqualTo(86);
    assertThat(comp.compensatesTransactionId()).isEqualTo("TX-88214");
    assertThat(comp.documentRef()).isEqualTo("RCV-INC-4471");
    assertThat(comp.reportedActor()).isEqualTo("test:Recovery approver");
    assertThat(store.events(org, 0, before.size())).as("history before the compensation is unchanged").isEqualTo(before);
    assertThat(incidents.find(org, "INC-4471").orElseThrow().status()).isEqualTo(IncidentRecord.Status.COMPENSATED);

    assertThat(recovery.history(org)).singleElement().satisfies(h -> {
      assertThat(h.recoveryId()).isEqualTo(out.recoveryId());
      assertThat(h.compensationTransactionId()).isEqualTo("TX-C88214");
      assertThat(h.actorKind()).isEqualTo("test");
      assertThat(h.correlationId()).isEqualTo(ctx.correlationId());
    });
    assertThat(audit.entries(org)).extracting(AuditLog.Entry::action).containsExactly("recovery.approved", "recovery.compensation_created");
    assertThat(audit.entries(org)).allSatisfy(e -> {
      assertThat(e.recoveryId()).isEqualTo(out.recoveryId());
      assertThat(e.correlationId()).isEqualTo(ctx.correlationId());
      assertThat(e.idempotencyKey()).isEqualTo("approve-INC-4471-a");
      assertThat(e.actorId()).isEqualTo("Recovery approver");
    });
    assertThat(rows("idempotency_record", org)).isEqualTo(1);

    RecoveryVerification v = verifier.verify(org, "INC-4471");
    assertThat(v.checks()).extracting(RecoveryVerification.Check::code).containsExactly("exactlyOneCompensation", "quantityNegatesFlagged",
        "historyPreserved", "recordedStatesPreserved", "projectionMatchesReplay", "observationsPreserved", "recordReferencesCompensation", "auditRecorded");
    assertThat(v.allPassed()).isTrue();
    assertThat(v.physical().reconciliation()).isEqualTo(RecoveryVerification.Reconciliation.NOT_AVAILABLE);
    assertThat(v.physical().statement()).contains("has not been independently verified");

    // The recorded past is unchanged; the corrected reading includes the later compensation.
    var at = reconstruction.corrected(org, Boundary.after("TX-88214"), BEAMS);
    assertThat(at.recorded()).isEqualTo(348);
    assertThat(at.corrected()).isEqualTo(434);
    assertThat(at.laterCompensations()).containsExactly("TX-C88214");
  }

  @Test
  void verificationKeepsCountTimeReconciliationApartFromThePresent() {
    OrganizationContext org = duplicateIncident();
    skuCount(org, "CC-B-1", 394, 30);
    approve(org, "approve-INC-4471-b", preview(org));
    operations.executeMovement(OperationContext.of(org, APPROVER),
        new MovementCommand("later-sale-0001", "TX-93001", SALE, BEAMS, -4, "SO-93001", null, store.currentSequence(org)));
    RecoveryVerification v = verifier.verify(org, "INC-4471");
    assertThat(v.allPassed()).isTrue();
    assertThat(v.physical().reconciliation()).isEqualTo(RecoveryVerification.Reconciliation.AT_COUNT_TIME);
    assertThat(v.physical().countRef()).isEqualTo("CC-B-1");
    assertThat(v.physical().correctedLedgerAtCount()).isEqualTo(394);
    assertThat(v.physical().remainingAtCount()).isZero();
    assertThat(v.physical().eventsSinceCount()).isEqualTo(1);
    assertThat(v.physical().statement()).contains("has not been independently verified");
  }

  @Test
  void missingEvidenceMustBeAcknowledgedAndCorroboratedEvidenceNeedNotBe() {
    OrganizationContext org = duplicateIncident();
    RecoveryPreview p = preview(org);
    var unacknowledged = new RecoveryApproval("approve-no-ack-1", "INC-4471", p.previewId(), p.planDigest(), false);
    assertRejected(() -> recovery.approve(OperationContext.of(org, APPROVER), unacknowledged), RejectionReason.EVIDENCE_NOT_ACKNOWLEDGED);
    assertNoRecovery(org, 308);
    assertThat(rejections.rejections(org)).extracting(RejectionRecorder.Rejection::reason).containsExactly("EVIDENCE_NOT_ACKNOWLEDGED");

    OrganizationContext counted = duplicateIncident();
    skuCount(counted, "CC-B-1", 394, 30);
    RecoveryPreview q = preview(counted);
    var out = recovery.approve(OperationContext.of(counted, APPROVER), new RecoveryApproval("approve-counted-1", "INC-4471", q.previewId(), q.planDigest(), false));
    assertThat(out.evidenceState()).isEqualTo("corroborates");
    assertThat(out.evidenceAcknowledged()).isFalse();
  }

  @Test
  void missingTamperedForeignAndMismatchedPreviewsAreRefused() {
    OrganizationContext org = duplicateIncident();
    RecoveryPreview p = preview(org);
    var ctx = OperationContext.of(org, APPROVER);
    assertRejected(() -> recovery.approve(ctx, new RecoveryApproval("approve-k-0001", "INC-4471", UUID.randomUUID(), p.planDigest(), true)),
        RejectionReason.INVALID_PREVIEW);
    String tampered = (p.planDigest().charAt(0) == 'a' ? "b" : "a") + p.planDigest().substring(1);
    assertRejected(() -> recovery.approve(ctx, new RecoveryApproval("approve-k-0002", "INC-4471", p.previewId(), tampered, true)),
        RejectionReason.INVALID_PREVIEW);
    assertThatThrownBy(() -> new RecoveryApproval("approve-k-0003", "INC-4471", null, p.planDigest(), true)).hasMessageContaining("reviewed preview");

    // Another incident of the same organization.
    store.importHistory(org, List.of(
        recorded(NewInventoryEvent.movement("TX-5001", RECEIPT, dev.rewind.support.PostgresTestBase.LINERS, 12, "PO-5001", at(40), "T"), at(40)),
        recorded(NewInventoryEvent.movement("TX-5002", RECEIPT, dev.rewind.support.PostgresTestBase.LINERS, 12, "PO-5001", at(41), "T"), at(41))));
    incidents.record(org, new NewIncident("INC-5002", "Receipt posted twice", LINERS, "TX-5001", "TX-5002", at(45), "Duplicate posting check", List.of()));
    assertRejected(() -> recovery.approve(ctx, new RecoveryApproval("approve-k-0004", "INC-5002", p.previewId(), p.planDigest(), true)),
        RejectionReason.INVALID_PREVIEW);

    // The same preview presented in another organization.
    OrganizationContext other = duplicateIncident();
    assertRejected(() -> recovery.approve(OperationContext.of(other, APPROVER), approval("approve-k-0005", p)), RejectionReason.CROSS_ORGANIZATION);
    assertNoRecovery(other, 308);
    assertThat(rejections.rejections(other)).singleElement().satisfies(r -> assertThat(r.reason()).isEqualTo("CROSS_ORGANIZATION"));
    assertThat(rows("inventory_event", org)).isEqualTo(7);
    assertThat(rows("recovery_record", org)).isZero();
  }

  @Test
  void anExpiredPreviewIsStale() throws Exception {
    OrganizationContext org = duplicateIncident();
    RecoveryPreview p = previews.preview(OperationContext.of(org, APPROVER), "INC-4471", Duration.ofMillis(50));
    // Bounded wait until the database clock has passed the expiry (not a concurrency arrangement).
    long deadline = System.nanoTime() + 5_000_000_000L;
    while (!jdbc.sql("select expires_at <= clock_timestamp() from recovery_preview where id = ?").param(p.previewId()).query(Boolean.class).single()) {
      if (System.nanoTime() > deadline) throw new AssertionError("the preview never expired");
      Thread.sleep(10);
    }
    assertRejected(() -> approve(org, "approve-expired-1", p), RejectionReason.STALE_PREVIEW, e -> assertThat(e.details()).containsEntry("cause", "expired"));
    assertNoRecovery(org, 308);
  }

  @Test
  void aRelevantChangeAfterThePreviewMakesItStaleButAnUnrelatedOneDoesNot() {
    // G (sequential form): a posting on the same position commits between preview and approval.
    OrganizationContext org = duplicateIncident();
    RecoveryPreview p = preview(org);
    store.append(org, NewInventoryEvent.movement("TX-94001", SALE, BEAMS, -3, "SO-94001", Instant.now().minusSeconds(30), "Store system"));
    assertRejected(() -> approve(org, "approve-stale-01", p), RejectionReason.STALE_PREVIEW,
        e -> assertThat(e.details()).containsEntry("cause", "state_changed").containsKeys("reviewedPositionVersion", "currentPositionVersion"));
    assertNoRecovery(org, 305);
    RecoveryOutcome fresh = approve(org, "approve-stale-02", preview(org));
    assertThat(fresh.beforeQuantity()).isEqualTo(305);
    assertThat(fresh.afterQuantity()).isEqualTo(391);

    // New physical evidence in the zone after the preview.
    OrganizationContext counted = duplicateIncident();
    RecoveryPreview q = preview(counted);
    counts.record(counted, dev.rewind.evidence.NewPhysicalCount.wholeZone("CC-Z-9", "rtm", "STO-B", 400, at(50), "Whole zone"), at(50));
    assertRejected(() -> approve(counted, "approve-stale-03", q), RejectionReason.STALE_PREVIEW);

    // A posting on another position does not touch the plan: the preview stays valid.
    OrganizationContext unrelated = duplicateIncident();
    RecoveryPreview r = preview(unrelated);
    store.append(unrelated, NewInventoryEvent.movement("TX-94002", SALE, LINERS, -3, "SO-94002", Instant.now().minusSeconds(30), "Store system"));
    assertThat(approve(unrelated, "approve-stale-04", r).afterQuantity()).isEqualTo(394);
  }

  @Test
  void retriesReturnTheCommittedOutcomeAndNewApprovalsCannotRepeatIt() {
    OrganizationContext org = duplicateIncident();
    RecoveryPreview p = preview(org);
    RecoveryOutcome first = approve(org, "approve-retry-01", p);
    // L: the client lost the response and retries; the preview is no longer current, the retry still answers.
    RecoveryOutcome retry = approve(org, "approve-retry-01", p);
    assertThat(retry.replayed()).isTrue();
    assertThat(retry.recoveryId()).isEqualTo(first.recoveryId());
    assertThat(retry.compensationSequence()).isEqualTo(first.compensationSequence());
    // A different request under the same key.
    assertRejected(() -> recovery.approve(OperationContext.of(org, APPROVER), new RecoveryApproval("approve-retry-01", "INC-4471", p.previewId(), p.planDigest(), false)),
        RejectionReason.IDEMPOTENCY_CONFLICT);
    // Another actor cannot replay someone else's approval.
    assertRejected(() -> recovery.approve(OperationContext.of(org, TrustedActor.test("Another approver")), approval("approve-retry-01", p)),
        RejectionReason.IDEMPOTENCY_CONFLICT);
    // A new approval with a new key does not bypass the checks.
    assertRejected(() -> approve(org, "approve-retry-02", p), RejectionReason.ALREADY_RECOVERED);
    assertThat(preview(org).assessment().eligibility()).isEqualTo(RecoveryEligibility.ALREADY_RECOVERED);
    assertThat(rows("recovery_record", org)).isEqualTo(1);
    assertThat(jdbc.sql("select count(*) from inventory_event where organization_id = ? and event_type = 'compensation'").param(org.organizationId())
        .query(Long.class).single()).isEqualTo(1);
    assertThat(rows("audit_event", org)).isEqualTo(2);
    assertThat(rejections.rejections(org)).extracting(RejectionRecorder.Rejection::reason)
        .containsExactly("IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT", "ALREADY_RECOVERED");
  }

  @Test
  void theRuntimeLoginCannotRewriteRecoveryAuditOrIdempotencyRecords() throws Exception {
    OrganizationContext org = duplicateIncident();
    approve(org, "approve-perm-01", preview(org));
    for (String table : List.of("recovery_preview", "recovery_record", "idempotency_record", "audit_event")) {
      assertPermissionDenied(() -> jdbc.sql("update " + table + " set organization_id = organization_id where organization_id = ?").param(org.organizationId()).update());
      assertPermissionDenied(() -> jdbc.sql("delete from " + table + " where organization_id = ?").param(org.organizationId()).update());
      assertThatThrownBy(() -> asOwner("delete from " + table + " where organization_id = '" + org.organizationId() + "'")).hasMessageContaining("append-only");
    }
    assertPermissionDenied(() -> jdbc.sql("truncate audit_event cascade").update());
    assertPermissionDenied(() -> jdbc.sql("update operation_rejection set reason = 'X' where organization_id = ?").param(org.organizationId()).update());
    assertPermissionDenied(() -> jdbc.sql("delete from operation_rejection where organization_id = ?").param(org.organizationId()).update());
    assertThat(rows("audit_event", org)).isEqualTo(2);
  }

  @Test
  void theDatabaseRefusesARecoveryRecordThatDoesNotMatchItsCompensation() throws Exception {
    OrganizationContext org = duplicateIncident();
    RecoveryPreview p = preview(org);
    // A compensation of the flagged event exists, but the record claims an unrelated event as its compensation.
    long unrelated = jdbc.sql("select id from inventory_event where organization_id = ? and transaction_id = 'TX-88219'").param(org.organizationId())
        .query(Long.class).single();
    long flagged = jdbc.sql("select id from inventory_event where organization_id = ? and transaction_id = 'TX-88214'").param(org.organizationId())
        .query(Long.class).single();
    long incident = jdbc.sql("select id from incident where organization_id = ?").param(org.organizationId()).query(Long.class).single();
    assertThatThrownBy(() -> jdbc.sql("""
            insert into recovery_record (organization_id, incident_id, preview_id, flagged_event_id, compensation_event_id, before_quantity, after_quantity,
                                         evidence_state, evidence_acknowledged, verification, actor_kind, actor_id, correlation_id)
            values (?, ?, ?, ?, ?, 308, 394, 'missing', true, '{}', 'test', 'x', gen_random_uuid())""")
        .params(org.organizationId(), incident, p.previewId(), flagged, unrelated).update())
        .hasMessageContaining("recovery_record_compensation");
    assertThatThrownBy(() -> jdbc.sql("""
            insert into recovery_record (organization_id, incident_id, preview_id, flagged_event_id, compensation_event_id, before_quantity, after_quantity,
                                         evidence_state, evidence_acknowledged, verification, actor_kind, actor_id, correlation_id)
            values (?, ?, ?, ?, ?, 308, 394, 'missing', false, '{}', 'test', 'x', gen_random_uuid())""")
        .params(org.organizationId(), incident, p.previewId(), flagged, unrelated).update())
        .hasMessageContaining("recovery_record_missing_evidence_acknowledged");
  }
}
