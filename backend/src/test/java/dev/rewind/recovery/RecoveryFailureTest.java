package dev.rewind.recovery;

import static org.assertj.core.api.Assertions.assertThat;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.RejectionRecorder;
import dev.rewind.operation.TransactionCheckpoints.Point;
import dev.rewind.organization.OrganizationContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * I, J and K: a recovery that fails part-way leaves nothing behind, and a later valid attempt
 * succeeds. Failures are real: a PostgreSQL trigger (created by the owner, limited to one test
 * organization) makes the database reject a required insert.
 */
class RecoveryFailureTest extends RecoveryTestSupport {

  @Autowired InventoryProjection projection;
  @Autowired RejectionRecorder rejections;

  /** Makes PostgreSQL refuse inserts into a table for this organization only. Returns the cleanup. */
  private AutoCloseable failInserts(OrganizationContext org, String table) throws Exception {
    String name = "test_fail_" + table + "_" + org.organizationId().toString().replace("-", "").substring(0, 12);
    asOwner("create function " + name + "() returns trigger language plpgsql as $$ begin if new.organization_id = '" + org.organizationId()
        + "' then raise exception 'injected failure on " + table + "'; end if; return new; end $$");
    asOwner("create trigger " + name + " before insert on " + table + " for each row execute function " + name + "()");
    return () -> {
      asOwner("drop trigger " + name + " on " + table);
      asOwner("drop function " + name + "()");
    };
  }

  private void assertRolledBackCompletely(OrganizationContext org, java.util.List<?> balancesBefore, long eventsBefore) {
    assertNoRecovery(org, 308);
    assertThat(rows("inventory_event", org)).isEqualTo(eventsBefore);
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(balancesBefore);
    assertThat(projection.inconsistentPositions(org)).isEmpty();
    assertThat(store.currentSequence(org)).as("the rolled-back sequence number is not consumed").isEqualTo(eventsBefore);
  }

  @Test
  void failingAfterTheCompensationButBeforeTheRecoveryRecordRollsEverythingBackAndARetrySucceeds() throws Exception {
    OrganizationContext org = duplicateIncident();
    var balances = projection.balances(org, InventoryScope.ALL);
    long events = rows("inventory_event", org);
    RecoveryPreview p = preview(org);
    try (AutoCloseable cleanup = failInserts(org, "recovery_record")) {
      assertRejected(() -> approve(org, "approve-fail-001", p), RejectionReason.DATABASE_FAILURE, e -> assertThat(e.retryable()).isTrue());
      assertRolledBackCompletely(org, balances, events);
    }
    assertThat(rejections.rejections(org)).singleElement().satisfies(r -> {
      assertThat(r.reason()).isEqualTo("DATABASE_FAILURE");
      assertThat(r.retryable()).isTrue();
      assertThat(r.detailsJson()).doesNotContain("injected").doesNotContain("insert");
    });
    // K: the same request, once the fault is gone, succeeds; the failed attempt stored nothing under its key.
    RecoveryOutcome out = approve(org, "approve-fail-001", p);
    assertThat(out.replayed()).isFalse();
    assertThat(out.afterQuantity()).isEqualTo(394);
    assertThat(verifier.verify(org, "INC-4471").allPassed()).isTrue();
  }

  @Test
  void failingWhileWritingTheAuditRecordRollsEverythingBack() throws Exception {
    OrganizationContext org = duplicateIncident();
    var balances = projection.balances(org, InventoryScope.ALL);
    long events = rows("inventory_event", org);
    RecoveryPreview p = preview(org);
    try (AutoCloseable cleanup = failInserts(org, "audit_event")) {
      assertRejected(() -> approve(org, "approve-fail-002", p), RejectionReason.DATABASE_FAILURE);
      assertRolledBackCompletely(org, balances, events);
    }
    assertThat(approve(org, "approve-fail-002", p).replayed()).isFalse();
    assertThat(rows("audit_event", org)).isEqualTo(2);
  }

  @Test
  void anApplicationFailureRightAfterTheCompensationIsAppendedRollsItBack() {
    OrganizationContext org = duplicateIncident();
    var balances = projection.balances(org, InventoryScope.ALL);
    long events = rows("inventory_event", org);
    RecoveryPreview p = preview(org);
    checkpoints.on(org, RecoveryService.APPROVE, Point.EFFECT_APPENDED, ctx -> {
      throw new IllegalStateException("crash between the compensation and the recovery record");
    });
    try {
      assertRejected(() -> approve(org, "approve-fail-003", p), RejectionReason.INTEGRITY_FAILURE);
      assertRolledBackCompletely(org, balances, events);
    } finally {
      checkpoints.clear(org);
    }
    assertThat(approve(org, "approve-fail-003", p).compensationTransactionId()).isEqualTo("TX-C88214");
  }

  @Test
  void aCommandFailingBeforeItsAuditRecordLeavesNeitherEventNorAudit(@Autowired dev.rewind.inventory.InventoryOperations operations) {
    OrganizationContext org = duplicateIncident();
    long events = rows("inventory_event", org);
    checkpoints.on(org, dev.rewind.inventory.InventoryOperations.EXECUTE_MOVEMENT, Point.BEFORE_AUDIT, ctx -> {
      throw new IllegalStateException("crash before the audit record");
    });
    var command = new dev.rewind.inventory.MovementCommand("move-fail-0001", "TX-95001", dev.rewind.ledger.EventType.SALE, BEAMS, -2, "SO-95001", null,
        store.currentSequence(org));
    try {
      assertRejected(() -> operations.executeMovement(dev.rewind.operation.OperationContext.of(org, APPROVER), command), RejectionReason.INTEGRITY_FAILURE);
    } finally {
      checkpoints.clear(org);
    }
    assertThat(rows("inventory_event", org)).isEqualTo(events);
    assertThat(rows("idempotency_record", org) + rows("audit_event", org)).isZero();
    assertThat(operations.executeMovement(dev.rewind.operation.OperationContext.of(org, APPROVER), command).replayed()).isFalse();
    assertThat(rows("audit_event", org)).isEqualTo(1);
  }
}
