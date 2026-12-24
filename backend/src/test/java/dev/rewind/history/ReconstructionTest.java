package dev.rewind.history;

import static dev.rewind.ledger.EventType.ADJUSTMENT;
import static dev.rewind.ledger.EventType.RECEIPT;
import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.PositionRef;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.ledger.PositionBalance;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class ReconstructionTest extends PostgresTestBase {

  @Autowired InventoryReconstruction reconstruction;

  private OrganizationContext incidentHistory() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(
        opening("OPEN-B", BEAMS, 520),
        opening("OPEN-L", LINERS, 0),
        move("TX-88190", RECEIPT, BEAMS, 120, 100),
        move("TX-88213", ADJUSTMENT, BEAMS, -86, 200),
        move("TX-88214", ADJUSTMENT, BEAMS, -86, 201),
        move("TX-50", RECEIPT, LINERS, 12, 202),
        move("TX-88219", SALE, BEAMS, -40, 210),
        move("TX-60", SALE, BEAMS_ON_PICK_FACE, -5, 211)));
    return org;
  }

  private Long quantity(HistoricalState state, PositionRef ref) {
    return state.position(ref).map(PositionBalance::quantity).orElse(null);
  }

  @Test
  void everyBoundaryResolvesInRecordedOrder() {
    OrganizationContext org = incidentHistory();
    var opening = reconstruction.reconstruct(org, Boundary.opening(), InventoryScope.ALL);
    assertThat(opening.sequence()).isNull();
    assertThat(quantity(opening, BEAMS)).isEqualTo(520);
    assertThat(quantity(opening, LINERS)).isZero();
    assertThat(opening.position(BEAMS_ON_PICK_FACE).orElseThrow().known()).isFalse();

    assertThat(quantity(reconstruction.reconstruct(org, Boundary.before("TX-88213"), InventoryScope.ALL), BEAMS)).isEqualTo(640);
    assertThat(quantity(reconstruction.reconstruct(org, Boundary.after("TX-88213"), InventoryScope.ALL), BEAMS)).isEqualTo(554);
    assertThat(quantity(reconstruction.reconstruct(org, Boundary.after("TX-88214"), InventoryScope.ALL), BEAMS)).isEqualTo(468);
    assertThat(quantity(reconstruction.reconstruct(org, Boundary.atSequence(7), InventoryScope.ALL), BEAMS)).isEqualTo(428);
    var current = reconstruction.reconstruct(org, Boundary.current(), InventoryScope.ALL);
    assertThat(current.sequence()).isEqualTo(8);
    assertThat(current.currentSequence()).isEqualTo(8);
    assertThat(quantity(current, BEAMS)).isEqualTo(428);
    assertThat(reconstruction.reconstruct(org, Boundary.recordedBy(at(201)), InventoryScope.ALL).sequence()).isEqualTo(5);
    assertThat(reconstruction.reconstruct(org, Boundary.atSequence(0), InventoryScope.ALL).positions()).isEmpty();
  }

  @Test
  void beforeAndAfterBalancesOfAnEvent() {
    OrganizationContext org = incidentHistory();
    EventBalance dup = reconstruction.around(org, "TX-88214");
    assertThat(dup.before()).isEqualTo(554);
    assertThat(dup.after()).isEqualTo(468);
    assertThat(dup.event().quantity()).isEqualTo(-86);
    EventBalance open = reconstruction.around(org, "OPEN-B");
    assertThat(open.before()).as("nothing was known before the opening balance").isNull();
    assertThat(open.after()).isEqualTo(520);
    EventBalance unknown = reconstruction.around(org, "TX-60");
    assertThat(unknown.before()).isNull();
    assertThat(unknown.after()).isNull();
  }

  @Test
  void aScopeSelectsPositionsButNeverDropsTheEventsBehindTheirBalances() {
    OrganizationContext org = incidentHistory();
    var all = reconstruction.reconstruct(org, Boundary.after("TX-88214"), InventoryScope.ALL);
    var beamsOnly = reconstruction.reconstruct(org, Boundary.current(), new InventoryScope(null, null, "SKU-20193"));
    var aisleB = reconstruction.reconstruct(org, Boundary.after("TX-88214"), new InventoryScope("rtm", "STO-B", null));
    assertThat(aisleB.positions()).containsExactly(all.position(BEAMS).orElseThrow());
    assertThat(beamsOnly.positions()).extracting(PositionBalance::position).containsExactly(BEAMS_ON_PICK_FACE, BEAMS);
    assertThat(aisleB.total()).isEqualTo(468);
    assertThat(reconstruction.reconstruct(org, Boundary.after("TX-88214"), new InventoryScope("zz", null, null)).positions()).isEmpty();
  }

  @Test
  void aMissingOpeningMakesTheBalanceAndTotalUnavailableNotZero() {
    OrganizationContext org = incidentHistory();
    var current = reconstruction.reconstruct(org, Boundary.current(), InventoryScope.ALL);
    assertThat(current.position(BEAMS_ON_PICK_FACE).orElseThrow().quantity()).isNull();
    assertThat(current.unknownPositions()).isEqualTo(1);
    assertThat(current.total()).isNull();
    assertThat(reconstruction.reconstruct(org, Boundary.current(), new InventoryScope("rtm", "STO-B", null)).total()).isEqualTo(428);
    assertThat(quantity(current, LINERS)).isEqualTo(12);
  }

  @Test
  void aLateArrivingEventNeverAppearsInStatesRecordedBeforeIt() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 100), move("TX-A", RECEIPT, BEAMS, 10, 600), move("TX-B", SALE, BEAMS, -5, 605)));
    // Occurred at 09:30 (minute 570) but reached Rewind at minute 610, after TX-A and TX-B.
    var late = NewInventoryEvent.movement("TX-LATE", SALE, BEAMS, -30, "SO-LATE", at(570), "ERP integration");
    store.importHistory(org, List.of(recorded(late, at(610))));
    assertThat(store.find(org, "TX-LATE").orElseThrow().sequence()).isEqualTo(4);
    assertThat(quantity(reconstruction.reconstruct(org, Boundary.after("TX-B"), InventoryScope.ALL), BEAMS)).isEqualTo(105);
    assertThat(quantity(reconstruction.reconstruct(org, Boundary.recordedBy(at(607)), InventoryScope.ALL), BEAMS))
        .as("what was known at minute 607, although the sale had already occurred").isEqualTo(105);
    assertThat(quantity(reconstruction.reconstruct(org, Boundary.current(), InventoryScope.ALL), BEAMS)).isEqualTo(75);
    assertThat(reconstruction.around(org, "TX-LATE").before()).isEqualTo(105);
  }

  @Test
  void boundariesOutsideThisOrganizationsHistoryAreRefused() {
    OrganizationContext org = incidentHistory();
    OrganizationContext other = newWarehouse();
    store.importHistory(other, List.of(opening("OPEN-B", BEAMS, 1), move("TX-ONLY-OTHER", SALE, BEAMS, -1, 1)));
    assertThatThrownBy(() -> reconstruction.reconstruct(org, Boundary.after("TX-404"), InventoryScope.ALL)).isInstanceOf(InvalidBoundaryException.class);
    assertThatThrownBy(() -> reconstruction.reconstruct(org, Boundary.before("TX-ONLY-OTHER"), InventoryScope.ALL)).isInstanceOf(InvalidBoundaryException.class);
    assertThatThrownBy(() -> reconstruction.around(org, "TX-ONLY-OTHER")).isInstanceOf(InvalidBoundaryException.class);
    assertThatThrownBy(() -> reconstruction.reconstruct(org, Boundary.atSequence(9), InventoryScope.ALL)).isInstanceOf(InvalidBoundaryException.class)
        .hasMessageContaining("latest is 8");
  }

  @Test
  void reconstructionIsReadOnly() {
    OrganizationContext org = incidentHistory();
    long events = rows("inventory_event", org);
    long balances = rows("inventory_balance", org);
    for (Boundary b : List.of(Boundary.opening(), Boundary.atSequence(3), Boundary.after("TX-88214"), Boundary.current())) {
      reconstruction.reconstruct(org, b, InventoryScope.ALL);
      reconstruction.reconstruct(org, b, InventoryScope.ALL, InventoryReconstruction.Mode.FULL_REPLAY);
    }
    assertThat(rows("inventory_event", org)).isEqualTo(events);
    assertThat(rows("inventory_balance", org)).isEqualTo(balances);
    assertThat(rows("inventory_snapshot", org)).isZero();
    assertThat(store.currentSequence(org)).isEqualTo(8);
  }
}
