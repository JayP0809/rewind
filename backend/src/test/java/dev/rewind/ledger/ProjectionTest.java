package dev.rewind.ledger;

import static dev.rewind.ledger.EventType.ADJUSTMENT;
import static dev.rewind.ledger.EventType.RECEIPT;
import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.PositionRef;
import dev.rewind.history.Boundary;
import dev.rewind.history.InventoryReconstruction;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class ProjectionTest extends PostgresTestBase {

  @Autowired InventoryProjection projection;
  @Autowired InventoryReconstruction reconstruction;

  private PositionBalance balance(OrganizationContext org, PositionRef ref) {
    return projection.balances(org, InventoryScope.of(ref)).getFirst();
  }

  @Test
  void theProjectionFollowsEveryAppendIncludingNegativeRecordedBalances() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 20), move("TX-1", RECEIPT, BEAMS, 5, 1), move("TX-2", SALE, BEAMS, -40, 2)));
    PositionBalance b = balance(org, BEAMS);
    assertThat(b.openingQuantity()).isEqualTo(20);
    assertThat(b.netChange()).isEqualTo(-35);
    assertThat(b.quantity()).as("a recorded fact is kept even when it drives the balance negative").isEqualTo(-15);
    assertThat(b.lastSequence()).isEqualTo(3);
    assertThat(b.eventCount()).isEqualTo(3);
    assertThat(jdbc.sql("select quantity from inventory_balance where organization_id = ? and position_id = ?")
        .params(org.organizationId(), b.positionId()).query(Long.class).single()).as("the stored generated column agrees").isEqualTo(-15);
  }

  @Test
  void aMissingOpeningIsUnknownWhileAKnownZeroIsZero() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-L", LINERS, 0), move("TX-1", SALE, BEAMS_ON_PICK_FACE, -3, 1), move("TX-2", RECEIPT, LINERS, 4, 2)));
    assertThat(balance(org, LINERS).quantity()).isEqualTo(4);
    PositionBalance unknown = balance(org, BEAMS_ON_PICK_FACE);
    assertThat(unknown.known()).isFalse();
    assertThat(unknown.quantity()).isNull();
    assertThat(unknown.netChange()).isEqualTo(-3);
    assertThat(jdbc.sql("select quantity from inventory_balance where organization_id = ? and position_id = ?")
        .params(org.organizationId(), unknown.positionId()).query((rs, n) -> rs.getObject(1)).list()).containsExactly((Object) null);
  }

  /** A deterministic mixed history over three positions (one without an opening balance). */
  static List<dev.rewind.ledger.HistoricalEvent> generatedHistory(int movements) {
    List<dev.rewind.ledger.HistoricalEvent> history = new ArrayList<>(List.of(opening("OPEN-B", BEAMS, 500), opening("OPEN-L", LINERS, 0)));
    PositionRef[] refs = {BEAMS, LINERS, BEAMS_ON_PICK_FACE};
    long x = 20193;
    for (int i = 0; i < movements; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      PositionRef ref = refs[(int) (x % 3)];
      int qty = (int) (x % 37) + 1;
      EventType type = switch ((int) (x / 7 % 3)) {
        case 0 -> RECEIPT;
        case 1 -> SALE;
        default -> ADJUSTMENT;
      };
      int signed = type == SALE ? -qty : type == ADJUSTMENT && x % 2 == 0 ? -qty : qty;
      history.add(move("TX-" + (100000 + i), type, ref, signed, 1 + i / 3));
    }
    return history;
  }

  @Test
  void rebuildingReproducesTheIncrementalProjectionAndAFullReplay() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, generatedHistory(400));
    var incremental = projection.balances(org, InventoryScope.ALL);
    assertThat(incremental).hasSize(3);
    assertThat(projection.inconsistentPositions(org)).isEmpty();

    var rebuilt = projection.rebuild(org);
    assertThat(rebuilt.throughSequence()).isEqualTo(402);
    assertThat(rebuilt.removedRows()).isEqualTo(3);
    assertThat(rebuilt.writtenRows()).isEqualTo(3);
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(incremental);
    assertThat(reconstruction.reconstruct(org, Boundary.current(), InventoryScope.ALL, InventoryReconstruction.Mode.FULL_REPLAY).positions())
        .isEqualTo(incremental);
  }

  @Test
  void aDamagedProjectionIsDetectedAndRepairedByRebuild() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, generatedHistory(60));
    var good = projection.balances(org, InventoryScope.ALL);
    long beams = catalog.positionId(org, BEAMS).orElseThrow();
    jdbc.sql("update inventory_balance set net_change = net_change + 1 where organization_id = ? and position_id = ?").params(org.organizationId(), beams).update();
    assertThat(projection.inconsistentPositions(org)).containsExactly(beams);
    projection.rebuild(org);
    assertThat(projection.inconsistentPositions(org)).isEmpty();
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(good);
  }

  @Test
  void aFailedProjectionUpdateRollsBackTheEventWithIt() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100), move("TX-1", SALE, BEAMS, -1, 1)));
    long beams = catalog.positionId(org, BEAMS).orElseThrow();
    // Put the projection out of step (ahead of the events), so applying the next event must fail.
    jdbc.sql("update inventory_balance set last_sequence = 999 where organization_id = ? and position_id = ?").params(org.organizationId(), beams).update();
    assertThatThrownBy(() -> store.importHistory(org, List.of(move("TX-2", SALE, BEAMS, -1, 2)))).isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("already at or past");
    assertThat(store.find(org, "TX-2")).as("the event did not persist without its projection update").isEmpty();
    assertThat(store.currentSequence(org)).isEqualTo(2);
    projection.rebuild(org);
    assertThat(store.importHistory(org, List.of(move("TX-2", SALE, BEAMS, -1, 2))).getFirst().sequence()).isEqualTo(3);
    assertThat(balance(org, BEAMS).quantity()).isEqualTo(98);
  }
}
