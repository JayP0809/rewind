package dev.rewind.ledger;

import static dev.rewind.ledger.EventType.ADJUSTMENT;
import static dev.rewind.ledger.EventType.RECEIPT;
import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.ledger.LedgerRejectedException.Reason;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

class EventStoreTest extends PostgresTestBase {

  @Autowired PlatformTransactionManager transactions;
  @Autowired InventoryProjection projection;

  private static NewInventoryEvent sale(String id, int quantity) {
    return NewInventoryEvent.movement(id, SALE, BEAMS, quantity, "SO-" + id, Instant.now().minusSeconds(60), "ERP integration");
  }

  @Test
  void appendsReceiveGaplessSequencesInAppendOrder() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 520), move("TX-1", RECEIPT, BEAMS, 120, 10), move("TX-2", SALE, BEAMS, -40, 20)));
    var live = store.append(org, sale("TX-3", -5));
    assertThat(store.events(org, 0, 10).stream().map(RecordedEvent::sequence)).containsExactly(1L, 2L, 3L, 4L);
    assertThat(store.events(org, 0, 10).stream().map(RecordedEvent::transactionId)).containsExactly("OPEN-B", "TX-1", "TX-2", "TX-3");
    assertThat(live.sequence()).isEqualTo(4);
    assertThat(store.currentSequence(org)).isEqualTo(4);
    assertThat(store.find(org, "TX-3").orElseThrow()).isEqualTo(live);
  }

  @Test
  void identicalTimestampsKeepTheirAppendOrder() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100), move("TX-A", ADJUSTMENT, BEAMS, -10, 30), move("TX-B", ADJUSTMENT, BEAMS, -20, 30)));
    var a = store.find(org, "TX-A").orElseThrow();
    var b = store.find(org, "TX-B").orElseThrow();
    assertThat(a.occurredAt()).isEqualTo(b.occurredAt());
    assertThat(a.recordedAt()).isEqualTo(b.recordedAt());
    assertThat(b.sequence()).isEqualTo(a.sequence() + 1);
  }

  @Test
  void liveAppendsUseDatabaseTimeAndHistoryCannotBeImportedOutOfOrder() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100)));
    Instant before = Instant.now().minusSeconds(5);
    var live = store.append(org, sale("TX-L", -1));
    assertThat(live.recordedAt()).isAfter(before).isAfterOrEqualTo(live.occurredAt());
    long sequence = store.currentSequence(org);
    assertThatThrownBy(() -> store.importHistory(org, List.of(move("TX-OLD", SALE, BEAMS, -1, 60))))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.RECORDED_OUT_OF_ORDER));
    assertThat(store.currentSequence(org)).as("nothing was recorded").isEqualTo(sequence);
  }

  @Test
  void anEventCannotBeRecordedBeforeItOccurred() {
    OrganizationContext org = newWarehouse();
    var event = NewInventoryEvent.movement("TX-F", RECEIPT, BEAMS, 5, "PO-1", at(90), null);
    assertThatThrownBy(() -> store.importHistory(org, List.of(recorded(event, at(80)))))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.OCCURRED_AFTER_RECORDED));
  }

  @Test
  void transactionIdsAreUniquePerOrganizationOnly() {
    OrganizationContext acme = newWarehouse();
    OrganizationContext other = newWarehouse();
    store.importHistory(acme, List.of(opening("OPEN-B", BEAMS, 100), move("TX-88213", ADJUSTMENT, BEAMS, -86, 10)));
    assertThatThrownBy(() -> store.importHistory(acme, List.of(move("TX-88213", ADJUSTMENT, BEAMS, -86, 11))))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.DUPLICATE_TRANSACTION_ID));
    store.importHistory(other, List.of(opening("OPEN-B", BEAMS, 7), move("TX-88213", RECEIPT, BEAMS, 3, 10)));
    assertThat(store.find(other, "TX-88213").orElseThrow().quantity()).isEqualTo(3);
    assertThat(store.find(acme, "TX-88213").orElseThrow().quantity()).isEqualTo(-86);
  }

  @Test
  void anOpeningBalanceMustComeFirstAndOnlyOnce() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(move("TX-1", SALE, LINERS, -3, 5)));
    assertThatThrownBy(() -> store.importHistory(org, List.of(recorded(NewInventoryEvent.opening("OPEN-L", LINERS, 50, at(6)), at(6)))))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.OPENING_NOT_FIRST));
    store.importHistory(org, List.of(recorded(NewInventoryEvent.opening("OPEN-B", BEAMS, 50, at(6)), at(6))));
    assertThatThrownBy(() -> store.importHistory(org, List.of(recorded(NewInventoryEvent.opening("OPEN-B2", BEAMS, 50, at(7)), at(7)))))
        .isInstanceOf(LedgerRejectedException.class).hasMessageContaining("first event");
  }

  @Test
  void compensationsMustExactlyNeutralizeOneEarlierMovementOfTheSamePosition() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 520), opening("OPEN-L", LINERS, 40), move("TX-88213", ADJUSTMENT, BEAMS, -86, 10),
        move("TX-88214", ADJUSTMENT, BEAMS, -86, 11), move("TX-9", SALE, LINERS, -4, 12)));
    var exact = recorded(NewInventoryEvent.compensation("TX-C88214", "TX-88214", BEAMS, 86, "RCV-INC-4471", at(20), "Demo"), at(20));
    var partial = recorded(NewInventoryEvent.compensation("TX-CX", "TX-88214", BEAMS, 80, "RCV-X", at(20), null), at(20));
    var wrongPosition = recorded(NewInventoryEvent.compensation("TX-CY", "TX-9", BEAMS, 4, "RCV-Y", at(20), null), at(20));
    var ofOpening = recorded(NewInventoryEvent.compensation("TX-CZ", "OPEN-B", BEAMS, -520, "RCV-Z", at(20), null), at(20));
    var unknown = recorded(NewInventoryEvent.compensation("TX-CU", "TX-404", BEAMS, 1, "RCV-U", at(20), null), at(20));

    assertThatThrownBy(() -> store.importHistory(org, List.of(partial))).isInstanceOf(LedgerRejectedException.class).hasMessageContaining("exactly neutralize");
    assertThatThrownBy(() -> store.importHistory(org, List.of(wrongPosition)))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.COMPENSATION_INVALID));
    assertThatThrownBy(() -> store.importHistory(org, List.of(ofOpening))).isInstanceOf(LedgerRejectedException.class).hasMessageContaining("only a movement");
    assertThatThrownBy(() -> store.importHistory(org, List.of(unknown)))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.UNKNOWN_COMPENSATION_TARGET));

    var applied = store.importHistory(org, List.of(exact)).getFirst();
    assertThat(applied.compensatesTransactionId()).isEqualTo("TX-88214");
    var twice = recorded(NewInventoryEvent.compensation("TX-C88214B", "TX-88214", BEAMS, 86, "RCV-INC-4471", at(21), null), at(21));
    assertThatThrownBy(() -> store.importHistory(org, List.of(twice)))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.ALREADY_COMPENSATED));
    assertThat(store.find(org, "TX-88214").orElseThrow().quantity()).as("the original stays as recorded").isEqualTo(-86);
  }

  @Test
  void positionsAndTargetsOfAnotherOrganizationDoNotResolve() {
    OrganizationContext acme = newWarehouse();
    OrganizationContext empty = newOrganization();
    store.importHistory(acme, List.of(opening("OPEN-B", BEAMS, 10), move("TX-1", SALE, BEAMS, -1, 1)));
    assertThatThrownBy(() -> store.importHistory(empty, List.of(opening("OPEN-B", BEAMS, 10))))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.UNKNOWN_POSITION));
    OrganizationContext other = newWarehouse();
    var stealing = recorded(NewInventoryEvent.compensation("TX-C1", "TX-1", BEAMS, 1, "RCV-1", at(5), null), at(5));
    assertThatThrownBy(() -> store.importHistory(other, List.of(stealing)))
        .isInstanceOfSatisfying(LedgerRejectedException.class, e -> assertThat(e.reason()).isEqualTo(Reason.UNKNOWN_COMPENSATION_TARGET));
  }

  private void rawInsert(OrganizationContext org, long positionId, String type, int quantity, Long sequence, int version, Long compensates) {
    jdbc.sql("""
            insert into inventory_event (organization_id, sequence, transaction_id, event_type, schema_version, position_id, quantity, document_ref,
                                         occurred_at, compensates_event_id)
            values (?, ?, ?, ?, ?, ?, ?, 'DOC-1', now() - interval '1 minute', ?)""")
        .params(org.organizationId(), new SqlParameterValue(Types.BIGINT, sequence), "TX-RAW-" + System.nanoTime(), type, version, positionId, quantity,
            new SqlParameterValue(Types.BIGINT, compensates))
        .update();
  }

  @Test
  void theDatabaseRefusesInvalidRowsEvenWithoutTheJavaService() {
    OrganizationContext org = newWarehouse();
    OrganizationContext other = newWarehouse();
    long beams = catalog.positionId(org, BEAMS).orElseThrow();
    long othersBeams = catalog.positionId(other, BEAMS).orElseThrow();
    assertThatThrownBy(() -> rawInsert(org, beams, "sale", 5, null, 1, null)).isInstanceOf(DataIntegrityViolationException.class).hasMessageContaining("inventory_event_effect_sign");
    assertThatThrownBy(() -> rawInsert(org, beams, "write_off", -5, null, 1, null)).hasMessageContaining("inventory_event_type_supported");
    assertThatThrownBy(() -> rawInsert(org, beams, "receipt", 5, 99L, 1, null)).hasMessageContaining("assigned by the event store");
    assertThatThrownBy(() -> rawInsert(org, beams, "receipt", 5, null, 2, null)).hasMessageContaining("inventory_event_schema_version_supported");
    assertThatThrownBy(() -> rawInsert(org, othersBeams, "receipt", 5, null, 1, null)).as("another organization's position")
        .isInstanceOf(DataIntegrityViolationException.class).hasMessageContaining("foreign key");
    assertThatThrownBy(() -> rawInsert(org, beams, "receipt", 5, null, 1, 1L)).hasMessageContaining("inventory_event_compensation_target");
    rawInsert(org, beams, "receipt", 5, null, 1, null);
    assertThat(store.currentSequence(org)).as("only the valid row was recorded, with no gap").isEqualTo(1);
  }

  @Test
  void aBatchIsAllOrNothing() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100)));
    var before = projection.balances(org, InventoryScope.ALL);
    var batch = List.of(move("TX-1", RECEIPT, BEAMS, 10, 5), move("TX-2", SALE, BEAMS, -3, 6), move("TX-1", SALE, BEAMS, -1, 7));
    assertThatThrownBy(() -> store.importHistory(org, batch)).isInstanceOf(LedgerRejectedException.class);
    assertThat(store.currentSequence(org)).isEqualTo(1);
    assertThat(store.find(org, "TX-2")).isEmpty();
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(before);
    assertThat(store.importHistory(org, List.of(move("TX-2", SALE, BEAMS, -3, 6))).getFirst().sequence()).as("no gap").isEqualTo(2);
  }

  @Test
  void theRuntimeRoleCannotUpdateDeleteOrTruncateHistory() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100), move("TX-1", SALE, BEAMS, -1, 1)));
    for (String sql : new String[] {"update inventory_event set quantity = -2 where organization_id = ?", "delete from inventory_event where organization_id = ?"}) {
      assertPermissionDenied(() -> jdbc.sql(sql).param(org.organizationId()).update());
    }
    assertPermissionDenied(() -> jdbc.sql("truncate inventory_event cascade").update());
    assertPermissionDenied(() -> jdbc.sql("update event_stream set last_sequence = 0 where organization_id = ?").param(org.organizationId()).update());
    assertThat(store.find(org, "TX-1").orElseThrow().quantity()).isEqualTo(-1);
  }

  @Test
  void theOwnerIsStillStoppedByTheAppendOnlyTrigger() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100), move("TX-1", SALE, BEAMS, -1, 1)));
    String where = " where organization_id = '" + org.organizationId() + "'";
    assertThatThrownBy(() -> asOwner("update inventory_event set quantity = -2" + where)).isInstanceOf(SQLException.class).hasMessageContaining("append-only");
    assertThatThrownBy(() -> asOwner("delete from inventory_event" + where)).hasMessageContaining("append-only");
    assertThatThrownBy(() -> asOwner("truncate inventory_event cascade")).hasMessageContaining("append-only");
    assertThat(store.find(org, "TX-1").orElseThrow().quantity()).isEqualTo(-1);
  }

  @Test
  void sequencesFollowCommitOrderAndARolledBackAppendLeavesNoGap() throws Exception {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100)));
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      CountDownLatch firstInserted = new CountDownLatch(1);
      CountDownLatch releaseFirst = new CountDownLatch(1);
      TransactionTemplate tx = new TransactionTemplate(transactions);
      Future<Long> first = pool.submit(() -> tx.execute(status -> {
        long seq = store.append(org, sale("TX-FIRST", -1)).sequence();
        firstInserted.countDown();
        await(releaseFirst);
        return seq;
      }));
      assertThat(firstInserted.await(10, TimeUnit.SECONDS)).isTrue();
      Future<Long> second = pool.submit(() -> tx.execute(status -> store.append(org, sale("TX-SECOND", -1)).sequence()));
      Thread.sleep(500);
      assertThat(second.isDone()).as("the second append waits for the first to commit").isFalse();
      releaseFirst.countDown();
      assertThat(first.get(10, TimeUnit.SECONDS)).isEqualTo(2);
      assertThat(second.get(10, TimeUnit.SECONDS)).isEqualTo(3);

      CountDownLatch thirdInserted = new CountDownLatch(1);
      CountDownLatch releaseThird = new CountDownLatch(1);
      Future<?> rolledBack = pool.submit(() -> tx.executeWithoutResult(status -> {
        store.append(org, sale("TX-ROLLED-BACK", -1));
        thirdInserted.countDown();
        await(releaseThird);
        status.setRollbackOnly();
      }));
      assertThat(thirdInserted.await(10, TimeUnit.SECONDS)).isTrue();
      Future<Long> fourth = pool.submit(() -> tx.execute(status -> store.append(org, sale("TX-FOURTH", -1)).sequence()));
      Thread.sleep(300);
      releaseThird.countDown();
      rolledBack.get(10, TimeUnit.SECONDS);
      assertThat(fourth.get(10, TimeUnit.SECONDS)).as("the rolled-back sequence is reused, leaving no gap").isEqualTo(4);
      assertThat(store.find(org, "TX-ROLLED-BACK")).isEmpty();
      assertThat(store.events(org, 0, 10).stream().map(RecordedEvent::sequence)).containsExactly(1L, 2L, 3L, 4L);
    } finally {
      pool.shutdownNow();
    }
  }

  private static void await(CountDownLatch latch) {
    try {
      if (!latch.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("timed out");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }
}
