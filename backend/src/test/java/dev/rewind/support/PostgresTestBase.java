package dev.rewind.support;

import dev.rewind.catalog.CatalogService;
import dev.rewind.catalog.PositionRef;
import dev.rewind.catalog.ZoneKind;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.HistoricalEvent;
import dev.rewind.ledger.InventoryEventStore;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.organization.OrganizationService;
import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Base for tests against real PostgreSQL. Skipped (not passed) when Docker is unavailable. Tests
 * commit for real and stay isolated by working in their own fresh organization.
 */
@SpringBootTest
// Tests create many accounts and requests in seconds; the limits themselves are tested in ApiLimitsTest.
@org.springframework.test.context.TestPropertySource(properties = {"rewind.limits.new-accounts-per-hour=100000", "rewind.limits.reads-per-minute=100000",
    "rewind.limits.writes-per-minute=100000", "rewind.limits.writes-per-hour=100000", "rewind.limits.starter-per-hour=100000",
    // Security scans are run explicitly by the tests that are about them.
    "rewind.monitoring.scan-interval=PT1H"})
@org.springframework.context.annotation.Import(TestCheckpoints.Config.class)
@AutoConfigureMockMvc
@Testcontainers(disabledWithoutDocker = true)
public abstract class PostgresTestBase {

  public static final PositionRef BEAMS = new PositionRef("rtm", "STO-B", "SKU-20193");
  public static final PositionRef LINERS = new PositionRef("rtm", "PCK", "SKU-10432");
  public static final PositionRef BEAMS_ON_PICK_FACE = new PositionRef("rtm", "PCK", "SKU-20193");
  public static final Instant T0 = Instant.parse("2026-11-01T00:00:00Z");

  @DynamicPropertySource
  static void database(DynamicPropertyRegistry registry) {
    var pg = SharedPostgres.container();
    registry.add("spring.datasource.url", pg::getJdbcUrl);
    registry.add("spring.datasource.username", () -> SharedPostgres.APP_USER);
    registry.add("spring.datasource.password", SharedPostgres::appPassword);
    registry.add("spring.flyway.user", pg::getUsername);
    registry.add("spring.flyway.password", pg::getPassword);
    // Enough connections for the concurrency tests to run every thread at once.
    registry.add("spring.datasource.hikari.maximum-pool-size", () -> "16");
  }

  @Autowired protected JdbcClient jdbc;
  @Autowired protected OrganizationService organizations;
  @Autowired protected CatalogService catalog;
  @Autowired protected InventoryEventStore store;
  @Autowired protected dev.rewind.incident.IncidentService incidents;
  @Autowired protected TestCheckpoints checkpoints;

  protected OrganizationContext newOrganization() {
    return organizations.create("t-" + UUID.randomUUID().toString().replace("-", ""), "Test organization (fictional)");
  }

  /** A fresh organization with a small Dallas catalog and three positions (no events yet). */
  protected OrganizationContext newWarehouse() {
    OrganizationContext org = newOrganization();
    catalog.addFacility(org, "rtm", "Dallas Hub", "US");
    catalog.addZone(org, "rtm", "STO-B", "Storage aisle B", ZoneKind.STORAGE);
    catalog.addZone(org, "rtm", "PCK", "Pick face", ZoneKind.PICKING);
    catalog.addZone(org, "rtm", "RCV", "Receiving docks", ZoneKind.RECEIVING);
    catalog.addProduct(org, "SKU-20193", "Steel Pallet Rack Beam", new BigDecimal("60.00"));
    catalog.addProduct(org, "SKU-10432", "Insulated Shipping Liner", new BigDecimal("18.00"));
    catalog.addPosition(org, BEAMS);
    catalog.addPosition(org, LINERS);
    catalog.addPosition(org, BEAMS_ON_PICK_FACE);
    return org;
  }

  protected static Instant at(int minutes) {
    return T0.plusSeconds(minutes * 60L);
  }

  protected static HistoricalEvent recorded(NewInventoryEvent event, Instant recordedAt) {
    return new HistoricalEvent(event, recordedAt);
  }

  protected static HistoricalEvent opening(String id, PositionRef ref, int quantity) {
    return recorded(NewInventoryEvent.opening(id, ref, quantity, T0), T0);
  }

  /** A movement that occurred and was recorded at the same minute. */
  protected static HistoricalEvent move(String id, EventType type, PositionRef ref, int quantity, int minute) {
    return recorded(NewInventoryEvent.movement(id, type, ref, quantity, "DOC-" + id, at(minute), "Test terminal"), at(minute));
  }

  protected long sequenceOf(OrganizationContext org, String transactionId) {
    return store.find(org, transactionId).orElseThrow().sequence();
  }

  protected long rows(String table, OrganizationContext org) {
    return jdbc.sql("select count(*) from " + table + " where organization_id = ?").param(org.organizationId()).query(Long.class).single();
  }

  /** Asserts the database refused the statement for lack of privilege (SQLSTATE 42501). */
  protected static void assertPermissionDenied(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
    org.assertj.core.api.Assertions.assertThatThrownBy(call).isInstanceOfSatisfying(org.springframework.dao.DataAccessException.class,
        e -> org.assertj.core.api.Assertions.assertThat(e.getMostSpecificCause()).isInstanceOfSatisfying(java.sql.SQLException.class,
            sql -> {
              org.assertj.core.api.Assertions.assertThat(sql.getSQLState()).isEqualTo("42501");
              org.assertj.core.api.Assertions.assertThat(sql.getMessage()).contains("permission denied");
            }));
  }

  /**
   * Dallas beams with a duplicated damage write-off, like INC-4471: opening 520, TX-88213 and
   * TX-88214 both write off 86 units for document ADJ-8821 a minute apart, TX-88219 sells 40.
   * Recorded balance 308; the correction adds 86 back (394). LINERS has an opening of 40.
   */
  protected OrganizationContext duplicateIncident() {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, java.util.List.of(opening("OPEN-B", BEAMS, 520), opening("OPEN-L", LINERS, 40),
        recorded(NewInventoryEvent.movement("TX-88213", EventType.ADJUSTMENT, BEAMS, -86, "ADJ-8821", at(10), "Test terminal"), at(10)),
        recorded(NewInventoryEvent.movement("TX-88214", EventType.ADJUSTMENT, BEAMS, -86, "ADJ-8821", at(11), "Test terminal"), at(11)),
        move("TX-88219", EventType.SALE, BEAMS, -40, 20)));
    incidents.record(org, new dev.rewind.incident.NewIncident("INC-4471", "Damage write-off ADJ-8821 posted twice", BEAMS, "TX-88213", "TX-88214",
        at(25), "Duplicate posting check", java.util.List.of()), at(25));
    return org;
  }

  /** Runs one statement as the schema owner, outside the application's access model. */
  protected static void asOwner(String sql) throws SQLException {
    try (Connection c = SharedPostgres.owner(); Statement st = c.createStatement()) {
      st.execute(sql);
    }
  }
}
