package dev.rewind.history;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.devdata.DevDataSeeder;
import dev.rewind.devdata.LedgerFixture;
import dev.rewind.history.InventoryReconstruction.Mode;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;

/** Snapshot-assisted replay against the full 2,067-event development ledger. */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class SnapshotTest extends PostgresTestBase {

  @Autowired DevDataSeeder seeder;
  @Autowired SnapshotService snapshots;
  @Autowired InventoryReconstruction reconstruction;

  OrganizationContext acme;
  long current;

  @BeforeAll
  void seed() {
    acme = seeder.seedLedgerFixture("acme-" + UUID.randomUUID().toString().substring(0, 8), LedgerFixture.load()).organization();
    current = store.currentSequence(acme);
  }

  @Test
  void seedingCreatedValidSnapshotsAtEveryMultipleOfTheInterval() {
    assertThat(current).isEqualTo(2067);
    assertThat(snapshots.list(acme)).extracting(SnapshotService.SnapshotInfo::sequence).containsExactly(1000L, 2000L);
    for (var s : snapshots.list(acme)) {
      assertThat(snapshots.validate(acme, s).valid()).isTrue();
      assertThat(snapshots.matchesEvents(acme, s)).isTrue();
      assertThat(s.positionCount()).isPositive();
    }
    assertThat(snapshots.ensureDue(acme)).as("idempotent").isEmpty();
  }

  @Test
  void snapshotAssistedReplayEqualsFullReplayAtEveryCheckedBoundary() {
    List<Long> boundaries = new ArrayList<>(List.of(0L, 1L, 32L, 33L, 999L, 1000L, 1001L, 1999L, 2000L, 2001L, current));
    for (long s = 0; s <= current; s += 41) boundaries.add(s);
    for (long s : boundaries) {
      var assisted = reconstruction.reconstruct(acme, Boundary.atSequence(s), InventoryScope.ALL, Mode.SNAPSHOT_ASSISTED);
      var full = reconstruction.reconstruct(acme, Boundary.atSequence(s), InventoryScope.ALL, Mode.FULL_REPLAY);
      assertThat(assisted.positions()).as("sequence " + s).isEqualTo(full.positions());
      assertThat(full.source().fullReplay()).isTrue();
      assertThat(assisted.source().snapshotSequence()).isEqualTo(s >= 2000 ? Long.valueOf(2000) : s >= 1000 ? Long.valueOf(1000) : null);
    }
    var scoped = new InventoryScope("rtm", "STO-B", null);
    assertThat(reconstruction.reconstruct(acme, Boundary.after("TX-88214"), scoped, Mode.SNAPSHOT_ASSISTED).positions())
        .isEqualTo(reconstruction.reconstruct(acme, Boundary.after("TX-88214"), scoped, Mode.FULL_REPLAY).positions());
  }

  @Test
  void snapshotAssistedReplayReadsOnlyTheEventsAfterTheSnapshot() {
    var state = reconstruction.reconstruct(acme, Boundary.current(), InventoryScope.ALL);
    assertThat(state.source().snapshotSequence()).isEqualTo(2000);
    assertThat(state.source().eventsAfterSnapshot()).isEqualTo(current - 2000);
    assertThat(reconstruction.reconstruct(acme, Boundary.atSequence(500), InventoryScope.ALL).source().fullReplay())
        .as("no snapshot before sequence 1000").isTrue();
  }

  @Test
  void anInvalidSnapshotIsRejectedReportedAndReplacedByAValidOne() throws Exception {
    var extra = snapshots.create(acme, 1500);
    assertThat(snapshots.validate(acme, extra).valid()).isTrue();
    long anyPosition = jdbc.sql("select position_id from inventory_snapshot_line where snapshot_id = ? limit 1").param(extra.id()).query(Long.class).single();
    asOwner("update inventory_snapshot_line set net_change = net_change + 1 where snapshot_id = " + extra.id() + " and position_id = " + anyPosition);

    var validation = snapshots.validate(acme, extra);
    assertThat(validation.valid()).isFalse();
    assertThat(validation.reason()).isEqualTo("checksum mismatch");
    var state = reconstruction.reconstruct(acme, Boundary.atSequence(1600), InventoryScope.ALL);
    assertThat(state.source().snapshotSequence()).as("falls back to the older valid snapshot").isEqualTo(1000);
    assertThat(state.source().rejectedSnapshots()).containsExactly("snapshot at sequence 1500: checksum mismatch");
    assertThat(state.positions()).isEqualTo(reconstruction.reconstruct(acme, Boundary.atSequence(1600), InventoryScope.ALL, Mode.FULL_REPLAY).positions());

    var regenerated = snapshots.regenerate(acme, 1500);
    assertThat(snapshots.validate(acme, regenerated).valid()).isTrue();
    assertThat(snapshots.matchesEvents(acme, regenerated)).isTrue();
    assertThat(reconstruction.reconstruct(acme, Boundary.atSequence(1600), InventoryScope.ALL).source().snapshotSequence()).isEqualTo(1500);
    jdbc.sql("delete from inventory_snapshot where organization_id = ? and sequence = 1500").param(acme.organizationId()).update();
  }

  @Test
  void aSnapshotWithAMissingLineIsRejected() {
    var extra = snapshots.create(acme, 1700);
    jdbc.sql("delete from inventory_snapshot_line where snapshot_id = ? and position_id = (select min(position_id) from inventory_snapshot_line where snapshot_id = ?)")
        .params(extra.id(), extra.id()).update();
    assertThat(snapshots.validate(acme, extra).reason()).startsWith("line count");
    var state = reconstruction.reconstruct(acme, Boundary.atSequence(1800), InventoryScope.ALL);
    assertThat(state.source().snapshotSequence()).isEqualTo(1000);
    assertThat(state.positions()).isEqualTo(reconstruction.reconstruct(acme, Boundary.atSequence(1800), InventoryScope.ALL, Mode.FULL_REPLAY).positions());
    jdbc.sql("delete from inventory_snapshot where id = ?").param(extra.id()).update();
  }

  @Test
  void snapshotsCanOnlyBeTakenInsideRecordedHistoryAndAreNotDuplicated() {
    assertThatThrownBy(() -> snapshots.create(acme, current + 1)).isInstanceOf(InvalidBoundaryException.class);
    assertThatThrownBy(() -> snapshots.create(acme, 0)).isInstanceOf(InvalidBoundaryException.class);
    assertThat(snapshots.create(acme, 1000).id()).isEqualTo(snapshots.find(acme, 1000).orElseThrow().id());
  }

  @Test
  void theChecksumCoversEveryValueAndTheOrganization() {
    var line = new dev.rewind.ledger.PositionBalance(1, BEAMS, 520L, -86, 40, 3);
    String base = SnapshotService.checksum(acme, 10, 1, List.of(line));
    assertThat(base).hasSize(64).isEqualTo(SnapshotService.checksum(acme, 10, 1, List.of(line)));
    assertThat(SnapshotService.checksum(acme, 11, 1, List.of(line))).isNotEqualTo(base);
    assertThat(SnapshotService.checksum(acme, 10, 1, List.of(new dev.rewind.ledger.PositionBalance(1, BEAMS, null, -86, 40, 3)))).isNotEqualTo(base);
    assertThat(SnapshotService.checksum(newOrganization(), 10, 1, List.of(line))).isNotEqualTo(base);
  }
}
