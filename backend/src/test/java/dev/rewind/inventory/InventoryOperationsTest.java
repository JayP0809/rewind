package dev.rewind.inventory;

import static dev.rewind.ledger.EventType.ADJUSTMENT;
import static dev.rewind.ledger.EventType.RECEIPT;
import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.RejectionRecorder;
import dev.rewind.operation.TrustedActor;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** Recorded facts versus validated commands, optimistic versions and idempotency, sequentially. */
class InventoryOperationsTest extends PostgresTestBase {

  @Autowired InventoryOperations operations;
  @Autowired InventoryProjection projection;
  @Autowired AuditLog audit;
  @Autowired RejectionRecorder rejections;

  static final TrustedActor CLERK = TrustedActor.test("Inventory clerk");

  private static MovementCommand sale(String key, String id, int quantity, long expectedVersion) {
    return new MovementCommand(key, id, SALE, BEAMS, -quantity, "SO-" + id, "Fictional customer", expectedVersion);
  }

  private long version(OrganizationContext org) {
    return projection.balances(org, InventoryScope.of(BEAMS)).getFirst().lastSequence();
  }

  private void assertRejected(Runnable call, RejectionReason reason) {
    assertThatThrownBy(call::run).isInstanceOfSatisfying(OperationRejectedException.class, e -> assertThat(e.reason()).isEqualTo(reason));
  }

  @Test
  void aRecordedFactIsKeptEvenWhenItIsAnOperationalError() {
    OrganizationContext org = duplicateIncident();
    var ctx = OperationContext.of(org, CLERK);
    // A store reports a sale far beyond recorded stock: a fact, recorded as reported.
    var outcome = operations.recordFact(ctx, new RecordFact("fact-key-0001",
        NewInventoryEvent.movement("TX-90001", SALE, BEAMS, -900, "SO-90001", Instant.now().minusSeconds(60), "Store system")));
    assertThat(outcome.balanceAfter()).isEqualTo(308 - 900);
    assertThat(outcome.replayed()).isFalse();
    assertThat(audit.entries(org)).singleElement().satisfies(a -> {
      assertThat(a.action()).isEqualTo("inventory.fact_recorded");
      assertThat(a.actorKind()).isEqualTo("test");
      assertThat(a.correlationId()).isEqualTo(ctx.correlationId());
      assertThat(a.detailsJson()).contains("\"balanceAfter\": -592");
    });
  }

  @Test
  void aRetriedFactReturnsTheCommittedResultAndAChangedOneIsRefused() {
    OrganizationContext org = duplicateIncident();
    var event = NewInventoryEvent.movement("TX-90002", RECEIPT, BEAMS, 30, "PO-90002", Instant.now().minusSeconds(60), "Dock scanner");
    var first = operations.recordFact(OperationContext.of(org, CLERK), new RecordFact("fact-key-0002", event));
    var retry = operations.recordFact(OperationContext.of(org, CLERK), new RecordFact("fact-key-0002", event));
    assertThat(retry.replayed()).isTrue();
    assertThat(retry.sequence()).isEqualTo(first.sequence());
    assertThat(rows("inventory_event", org)).isEqualTo(6);
    assertThat(rows("audit_event", org)).isEqualTo(1);
    var changed = NewInventoryEvent.movement("TX-90002", RECEIPT, BEAMS, 31, "PO-90002", event.occurredAt(), "Dock scanner");
    assertRejected(() -> operations.recordFact(OperationContext.of(org, CLERK), new RecordFact("fact-key-0002", changed)), RejectionReason.IDEMPOTENCY_CONFLICT);
    assertRejected(() -> operations.recordFact(OperationContext.of(org, TrustedActor.test("Someone else")), new RecordFact("fact-key-0002", event)),
        RejectionReason.IDEMPOTENCY_CONFLICT);
    assertThatThrownBy(() -> new RecordFact("fact-key-0003",
        NewInventoryEvent.compensation("TX-C1", "TX-88214", BEAMS, 86, "RCV-1", Instant.now(), "x"))).isInstanceOfSatisfying(OperationRejectedException.class,
            e -> assertThat(e.reason()).isEqualTo(RejectionReason.UNSUPPORTED));
  }

  @Test
  void aCommandWithTheCurrentVersionSucceedsAndAdvancesIt() {
    OrganizationContext org = duplicateIncident();
    long v0 = version(org);
    var out = operations.executeMovement(OperationContext.of(org, CLERK), sale("move-key-0001", "TX-91001", 8, v0));
    assertThat(out.previousVersion()).isEqualTo(v0);
    assertThat(out.positionVersion()).isEqualTo(out.sequence()).isGreaterThan(v0);
    assertThat(out.balanceBefore()).isEqualTo(308);
    assertThat(out.balanceAfter()).isEqualTo(300);
    assertThat(version(org)).isEqualTo(out.positionVersion());
    assertThat(store.find(org, "TX-91001").orElseThrow().reportedActor()).isEqualTo("test:Inventory clerk");
    var again = operations.executeMovement(OperationContext.of(org, CLERK), sale("move-key-0001", "TX-91001", 8, v0));
    assertThat(again.replayed()).isTrue();
    assertThat(again.sequence()).as("a retry after commit returns the committed result, not a version conflict").isEqualTo(out.sequence());
  }

  @Test
  void aStaleVersionIsRejectedWithoutAnyMutationAndLeavesEvidence() {
    OrganizationContext org = duplicateIncident();
    long v0 = version(org);
    operations.executeMovement(OperationContext.of(org, CLERK), sale("move-key-0002", "TX-91002", 5, v0));
    long events = rows("inventory_event", org);
    var balances = projection.balances(org, InventoryScope.ALL);
    var ctx = OperationContext.of(org, CLERK);
    assertThatThrownBy(() -> operations.executeMovement(ctx, sale("move-key-0003", "TX-91003", 5, v0)))
        .isInstanceOfSatisfying(OperationRejectedException.class, e -> {
          assertThat(e.reason()).isEqualTo(RejectionReason.VERSION_CONFLICT);
          assertThat(e.details()).containsEntry("expectedVersion", v0).containsKey("currentVersion");
        });
    assertThat(rows("inventory_event", org)).isEqualTo(events);
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(balances);
    assertThat(rows("idempotency_record", org)).isEqualTo(1);
    assertThat(rows("audit_event", org)).isEqualTo(1);
    assertThat(rejections.rejections(org)).singleElement().satisfies(r -> {
      assertThat(r.reason()).isEqualTo("VERSION_CONFLICT");
      assertThat(r.retryable()).isFalse();
      assertThat(r.correlationId()).isEqualTo(ctx.correlationId());
      assertThat(r.idempotencyKey()).isEqualTo("move-key-0003");
    });
    // After re-reading the version, the same intent succeeds under a new key... or the old one.
    var retried = operations.executeMovement(OperationContext.of(org, CLERK), sale("move-key-0003", "TX-91003", 5, version(org)));
    assertThat(retried.replayed()).as("the rejected attempt stored nothing under its key").isFalse();
  }

  @Test
  void commandsEnforceTheirPreconditions() {
    OrganizationContext org = duplicateIncident();
    assertRejected(() -> operations.executeMovement(OperationContext.of(org, CLERK), sale("move-key-0004", "TX-91004", 309, version(org))),
        RejectionReason.PRECONDITION_FAILED);
    // The pick-face position has no opening balance: its quantity is unknown, so a command cannot be checked.
    assertRejected(() -> operations.executeMovement(OperationContext.of(org, CLERK),
        new MovementCommand("move-key-0005", "TX-91005", RECEIPT, BEAMS_ON_PICK_FACE, 5, "PO-91005", null, 0)), RejectionReason.PRECONDITION_FAILED);
    assertThatThrownBy(() -> new MovementCommand("move-key-0006", "TX-91006", EventType.TRANSFER_OUT, BEAMS, -5, "TR-1", null, 1))
        .isInstanceOfSatisfying(OperationRejectedException.class, e -> assertThat(e.reason()).isEqualTo(RejectionReason.UNSUPPORTED));
    assertThatThrownBy(() -> new MovementCommand("move-key-0007", "TX-91007", SALE, BEAMS, 5, "SO-1", null, 1))
        .isInstanceOfSatisfying(OperationRejectedException.class, e -> assertThat(e.reason()).isEqualTo(RejectionReason.INVALID_REQUEST));
    assertRejected(() -> operations.executeMovement(OperationContext.of(org, CLERK),
        new MovementCommand("move-key-0008", "TX-88214", ADJUSTMENT, BEAMS, -1, "ADJ-1", null, version(org))), RejectionReason.INVALID_REQUEST);
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    assertThat(rows("audit_event", org)).isZero();
    assertThat(rejections.rejections(org)).extracting(RejectionRecorder.Rejection::reason)
        .containsExactly("PRECONDITION_FAILED", "PRECONDITION_FAILED", "INVALID_REQUEST");
  }

  @Test
  void keysAreScopedToOrganizationAndOperation() {
    OrganizationContext a = duplicateIncident();
    OrganizationContext b = duplicateIncident();
    var inA = operations.executeMovement(OperationContext.of(a, CLERK), sale("shared-key-01", "TX-92001", 1, version(a)));
    var inB = operations.executeMovement(OperationContext.of(b, CLERK), sale("shared-key-01", "TX-92001", 1, version(b)));
    assertThat(inB.replayed()).isFalse();
    assertThat(inA.replayed()).isFalse();
    var fact = operations.recordFact(OperationContext.of(a, CLERK), new RecordFact("shared-key-01",
        NewInventoryEvent.movement("TX-92002", RECEIPT, BEAMS, 3, "PO-92002", Instant.now().minusSeconds(60), "Dock scanner")));
    assertThat(fact.replayed()).as("another operation, another key space").isFalse();
  }

  @Test
  void anOperationCannotJoinACallersTransaction(@Autowired org.springframework.transaction.PlatformTransactionManager tm) {
    OrganizationContext org = duplicateIncident();
    var tx = new org.springframework.transaction.support.TransactionTemplate(tm);
    assertThatThrownBy(() -> tx.executeWithoutResult(s -> operations.executeMovement(OperationContext.of(org, CLERK), sale("move-key-0009", "TX-91009", 1, 5))))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("root of its own transaction");
  }
}
