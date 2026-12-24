package dev.rewind.evidence;

import static dev.rewind.ledger.EventType.ADJUSTMENT;
import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.incident.IncidentRecord;
import dev.rewind.incident.IncidentService;
import dev.rewind.incident.NewIncident;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;

class PhysicalCountAndIncidentTest extends PostgresTestBase {

  @Autowired PhysicalCountService counts;
  @Autowired IncidentService incidents;
  @Autowired InventoryProjection projection;

  private OrganizationContext duplicateScenario() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 520), opening("OPEN-L", LINERS, 40), move("TX-88213", ADJUSTMENT, BEAMS, -86, 10),
        move("TX-88214", ADJUSTMENT, BEAMS, -86, 11), move("TX-88219", SALE, BEAMS, -40, 20), move("TX-9", SALE, LINERS, -4, 21)));
    counts.record(org, NewPhysicalCount.wholeZone("CC-rtm-sto-b-30b", "rtm", "STO-B", 394, at(30), "Cycle count of the whole zone"), at(30));
    return org;
  }

  private NewIncident inc4471(String flagged, List<String> evidence) {
    return new NewIncident("INC-4471", "Damage write-off ADJ-8821 posted twice", BEAMS, "TX-88213", flagged, at(25), "Duplicate posting check", evidence);
  }

  @Test
  void aWholeZoneCountIsKeptAsAZoneCountAndNeverSplitBySku() {
    OrganizationContext org = duplicateScenario();
    PhysicalCount count = counts.find(org, "CC-rtm-sto-b-30b").orElseThrow();
    assertThat(count.scope()).isEqualTo("zone");
    assertThat(count.sku()).isNull();
    assertThat(count.countedQuantity()).isEqualTo(394);
    assertThat(count.observedAt()).isEqualTo(at(30));
    var skuCount = counts.record(org, new NewPhysicalCount("CC-PCK-1", "rtm", "PCK", "SKU-10432", 36, at(31), "Spot count of one SKU"));
    assertThat(skuCount.scope()).isEqualTo("position");
    assertThat(skuCount.sku()).isEqualTo("SKU-10432");
    assertThat(counts.forZone(org, "rtm", "STO-B")).extracting(PhysicalCount::countRef).containsExactly("CC-rtm-sto-b-30b");
  }

  @Test
  void countsMustBeOfStockZonesAndOfPositionsThatExist() {
    OrganizationContext org = duplicateScenario();
    assertThatThrownBy(() -> counts.record(org, NewPhysicalCount.wholeZone("CC-RCV-1", "rtm", "RCV", 3, at(40), "Dock count")))
        .isInstanceOf(DataIntegrityViolationException.class);
    assertThatThrownBy(() -> counts.record(org, new NewPhysicalCount("CC-X", "rtm", "STO-B", "SKU-10432", 3, at(40), "SKU not held in aisle B")))
        .isInstanceOf(DataIntegrityViolationException.class);
    assertThatThrownBy(() -> counts.record(org, NewPhysicalCount.wholeZone("CC-rtm-sto-b-30b", "rtm", "STO-B", 1, at(40), "Same reference")))
        .isInstanceOf(DataIntegrityViolationException.class).hasMessageContaining("physical_count_ref_unique");
  }

  @Test
  void countsNeverChangeTheLedgerAndCompensationsNeverChangeCounts() throws SQLException {
    OrganizationContext org = duplicateScenario();
    var balancesBefore = projection.balances(org, InventoryScope.ALL);
    long sequenceBefore = store.currentSequence(org);
    counts.record(org, NewPhysicalCount.wholeZone("CC-2", "rtm", "STO-B", 999, at(35), "Second count"), at(35));
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(balancesBefore);
    assertThat(store.currentSequence(org)).isEqualTo(sequenceBefore);

    PhysicalCount before = counts.find(org, "CC-rtm-sto-b-30b").orElseThrow();
    store.append(org, NewInventoryEvent.compensation("TX-C88214", "TX-88214", BEAMS, 86, "RCV-INC-4471", Instant.now().minusSeconds(30), "Demo operator"));
    assertThat(counts.find(org, "CC-rtm-sto-b-30b").orElseThrow()).isEqualTo(before);

    assertPermissionDenied(() -> jdbc.sql("update physical_count set counted_quantity = 1 where organization_id = ?").param(org.organizationId()).update());
    assertThatThrownBy(() -> asOwner("update physical_count set counted_quantity = 1 where organization_id = '" + org.organizationId() + "'"))
        .hasMessageContaining("append-only");
  }

  @Test
  void anIncidentKeepsItsEventsEvidenceAndADerivedStatus() {
    OrganizationContext org = duplicateScenario();
    IncidentRecord recorded = incidents.record(org, inc4471("TX-88214", List.of("CC-rtm-sto-b-30b")), at(26));
    assertThat(recorded.position()).isEqualTo(BEAMS);
    assertThat(recorded.originalTransactionId()).isEqualTo("TX-88213");
    assertThat(recorded.flaggedTransactionId()).isEqualTo("TX-88214");
    assertThat(recorded.evidenceCountRefs()).containsExactly("CC-rtm-sto-b-30b");
    assertThat(recorded.detectedAt()).isEqualTo(at(25));
    assertThat(recorded.status()).isEqualTo(IncidentRecord.Status.OPEN);

    store.append(org, NewInventoryEvent.compensation("TX-C88214", "TX-88214", BEAMS, 86, "RCV-INC-4471", Instant.now().minusSeconds(30), "Demo operator"));
    IncidentRecord after = incidents.find(org, "INC-4471").orElseThrow();
    assertThat(after.status()).isEqualTo(IncidentRecord.Status.COMPENSATED);
    assertThat(after.compensatedBy()).isEqualTo("TX-C88214");
    assertPermissionDenied(() -> jdbc.sql("delete from incident where organization_id = ?").param(org.organizationId()).update());
  }

  @Test
  void anIncidentCannotCiteEventsOfAnotherPositionAndFailsAsAWhole() {
    OrganizationContext org = duplicateScenario();
    assertThatThrownBy(() -> incidents.record(org, inc4471("TX-9", List.of())))
        .isInstanceOf(DataIntegrityViolationException.class).hasMessageContaining("incident_event_same_position");
    assertThat(incidents.find(org, "INC-4471")).as("nothing of the incident was kept").isEmpty();
  }

  @Test
  void anIncidentCannotReachIntoAnotherOrganization() throws SQLException {
    OrganizationContext org = duplicateScenario();
    OrganizationContext other = duplicateScenario();
    IncidentRecord mine = incidents.record(org, inc4471("TX-88214", List.of()));
    assertThat(incidents.find(other, "INC-4471")).isEmpty();
    assertThatThrownBy(() -> incidents.record(other, inc4471("TX-88214", List.of("CC-404")))).hasMessageContaining("No physical count CC-404");

    long myIncident = jdbc.sql("select id from incident where organization_id = ? and incident_ref = 'INC-4471'").param(org.organizationId()).query(Long.class).single();
    long othersCount = jdbc.sql("select id from physical_count where organization_id = ?").param(other.organizationId()).query(Long.class).single();
    assertThatThrownBy(() -> jdbc.sql("insert into incident_count (organization_id, incident_id, count_id) values (?, ?, ?)")
        .params(org.organizationId(), myIncident, othersCount).update()).isInstanceOf(DataIntegrityViolationException.class).hasMessageContaining("foreign key");
    assertThat(mine.evidenceCountRefs()).isEmpty();
  }
}
