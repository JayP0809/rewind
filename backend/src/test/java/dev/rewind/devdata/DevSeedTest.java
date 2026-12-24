package dev.rewind.devdata;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.PositionRef;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.support.PostgresTestBase;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;

class DevSeedTest extends PostgresTestBase {

  @Autowired DevDataSeeder seeder;
  @Autowired InventoryProjection projection;
  @Autowired ApplicationContext context;

  @Test
  void seedingIsRepeatableAndNeverDuplicatesData() {
    String slug = "seed-" + UUID.randomUUID().toString().substring(0, 8);
    var first = seeder.seedLedgerFixture(slug, LedgerFixture.load());
    assertThat(first.outcome()).isEqualTo(DevDataSeeder.Outcome.SEEDED);
    assertThat(first.events()).isEqualTo(2067);
    assertThat(first.counts()).isEqualTo(121);
    assertThat(first.incidents()).isEqualTo(3);
    assertThat(first.snapshots()).isEqualTo(2);
    var balances = projection.balances(first.organization(), InventoryScope.ALL);

    var second = seeder.seedLedgerFixture(slug, LedgerFixture.load());
    assertThat(second.outcome()).isEqualTo(DevDataSeeder.Outcome.ALREADY_PRESENT);
    assertThat(rows("inventory_event", first.organization())).isEqualTo(2067);
    assertThat(rows("physical_count", first.organization())).isEqualTo(121);
    assertThat(rows("inventory_snapshot", first.organization())).isEqualTo(2);
    assertThat(projection.balances(first.organization(), InventoryScope.ALL)).isEqualTo(balances);
  }

  @Test
  void openingBalancesMissingFromTheDemoAreNotInvented() {
    var acme = seeder.seedLedgerFixture("seed-" + UUID.randomUUID().toString().substring(0, 8), LedgerFixture.load()).organization();
    var balances = projection.balances(acme, InventoryScope.ALL);
    assertThat(balances).hasSize(34);
    assertThat(balances.stream().filter(b -> !b.known()).map(b -> b.position().toString()))
        .containsExactlyInAnyOrder("aus/STO-A/SKU-10432", "den/PCK/SKU-55210");
  }

  @Test
  void aSecondOrganizationReusesTheSameBusinessIdentifiersInIsolation() {
    var acme = seeder.seedLedgerFixture("seed-" + UUID.randomUUID().toString().substring(0, 8), LedgerFixture.load()).organization();
    var nordlicht = seeder.seedSecondOrganization("nordlicht-" + UUID.randomUUID().toString().substring(0, 8)).organization();
    var beams = new PositionRef("rtm", "STO-B", "SKU-20193");
    assertThat(store.find(nordlicht, "TX-88213").orElseThrow().quantity()).isEqualTo(30);
    assertThat(store.find(acme, "TX-88213").orElseThrow().quantity()).isEqualTo(-86);
    assertThat(projection.balances(nordlicht, InventoryScope.ALL)).singleElement().satisfies(b -> assertThat(b.quantity()).isEqualTo(91));
    assertThat(projection.balances(acme, InventoryScope.of(beams)).getFirst().quantity()).isEqualTo(355);
  }

  @Test
  void aPartlyPresentOrganizationIsReportedNotPatched() {
    var org = newOrganization();
    assertThatThrownBy(() -> seeder.seedLedgerFixture(org.slug(), LedgerFixture.load())).isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("refusing to modify");
  }

  @Test
  void nothingIsSeededAutomaticallyWithoutTheDevSeedProfile() {
    assertThat(context.getBeanNamesForType(DevSeedRunner.class)).isEmpty();
    assertThat(organizations.findBySlug(DevDataSeeder.ACME_SLUG)).isEmpty();
  }
}
