package dev.rewind.devdata;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.CatalogService;
import dev.rewind.catalog.PositionRef;
import dev.rewind.catalog.ZoneKind;
import dev.rewind.evidence.NewPhysicalCount;
import dev.rewind.evidence.PhysicalCountService;
import dev.rewind.history.SnapshotService;
import dev.rewind.incident.IncidentService;
import dev.rewind.incident.NewIncident;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.HistoricalEvent;
import dev.rewind.ledger.InventoryEventStore;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.organization.OrganizationService;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Loads fictional development data through the same services production code uses. Repeatable:
 * an organization that is already fully seeded is left alone, and a partially seeded one (which a
 * single transaction makes impossible) is reported rather than patched. Runs only when called:
 * from tests, from {@link DevSeedRunner} under the explicit dev-seed profile, or (only
 * {@link #load}) from the authorized starter dataset operation on a person's own empty workspace.
 */
@Service
@RequiresDatabase
public class DevDataSeeder {

  public static final String ACME_SLUG = "acme-logistics";
  public static final String SECOND_SLUG = "nordlicht-freight";

  public enum Outcome { SEEDED, ALREADY_PRESENT }

  public record Result(OrganizationContext organization, Outcome outcome, long events, long counts, long incidents, int snapshots) {}

  private final OrganizationService organizations;
  private final CatalogService catalog;
  private final InventoryEventStore events;
  private final PhysicalCountService counts;
  private final IncidentService incidents;
  private final SnapshotService snapshots;
  private final JdbcClient jdbc;

  public DevDataSeeder(OrganizationService organizations, CatalogService catalog, InventoryEventStore events, PhysicalCountService counts,
      IncidentService incidents, SnapshotService snapshots, JdbcClient jdbc) {
    this.organizations = organizations;
    this.catalog = catalog;
    this.events = events;
    this.counts = counts;
    this.incidents = incidents;
    this.snapshots = snapshots;
    this.jdbc = jdbc;
  }

  /** Opening balances get deterministic ids; the demo has none for them. */
  public static String openingId(String facility, String zone, String sku) {
    return "OPEN-" + facility + "-" + zone + "-" + sku;
  }

  /** Seeds the Acme Logistics fixture into the organization with this slug. */
  @Transactional
  public Result seedLedgerFixture(String slug, LedgerFixture fixture) {
    long expectedEvents = fixture.openingBalances().size() + fixture.transactions().size();
    var existing = organizations.findBySlug(slug);
    if (existing.isPresent()) return verifyComplete(existing.get(), expectedEvents, fixture.physicalCounts().size(), fixture.incidents().size());

    OrganizationContext org = organizations.create(slug, fixture.organization().displayName());
    int created = load(org, fixture);
    return new Result(org, Outcome.SEEDED, expectedEvents, fixture.physicalCounts().size(), fixture.incidents().size(), created);
  }

  /**
   * Writes the fixture's catalog, history, counts and incident into an empty organization, in the
   * caller's transaction. Returns the number of snapshots created.
   */
  @Transactional
  public int load(OrganizationContext org, LedgerFixture fixture) {
    fixture.facilities().forEach(f -> catalog.addFacility(org, f.code(), f.name(), f.countryCode()));
    fixture.zones().forEach(z -> catalog.addZone(org, z.facility(), z.code(), z.name(), ZoneKind.valueOf(z.kind().toUpperCase())));
    fixture.products().forEach(p -> catalog.addProduct(org, p.sku(), p.name(), p.unitCost()));

    // Positions: every SKU-zone pair with an opening balance or a posting. Pairs that only have
    // postings keep no opening balance, so their quantity stays unknown, as in the demo.
    Set<PositionRef> positions = new LinkedHashSet<>();
    fixture.openingBalances().forEach(o -> positions.add(new PositionRef(o.facility(), o.zone(), o.sku())));
    fixture.transactions().forEach(t -> positions.add(new PositionRef(t.facility(), t.zone(), t.sku())));
    positions.forEach(p -> catalog.addPosition(org, p));

    List<HistoricalEvent> history = new ArrayList<>();
    for (var o : fixture.openingBalances()) {
      var ref = new PositionRef(o.facility(), o.zone(), o.sku());
      history.add(new HistoricalEvent(NewInventoryEvent.opening(openingId(o.facility(), o.zone(), o.sku()), ref, o.quantity(), fixture.windowStart()), fixture.windowStart()));
    }
    // The demo has one timestamp per posting; it is both when it occurred and when it was recorded.
    for (var t : fixture.transactions()) {
      var ref = new PositionRef(t.facility(), t.zone(), t.sku());
      var event = new NewInventoryEvent(t.id(), EventType.valueOf(t.type().toUpperCase()), ref, t.quantity(), t.documentRef(), t.occurredAt(), t.actor(),
          t.counterparty(), t.compensates());
      history.add(new HistoricalEvent(event, t.occurredAt()));
    }
    events.importHistory(org, history);

    for (var c : fixture.physicalCounts()) {
      counts.record(org, NewPhysicalCount.wholeZone(c.id(), c.facility(), c.zone(), c.countedUnits(), c.observedAt(),
          "Cycle count of the whole zone (fictional demo data)"), c.observedAt());
    }
    for (var i : fixture.incidents()) {
      incidents.record(org, new NewIncident(i.id(), i.title(), new PositionRef(i.facility(), i.zone(), i.sku()), i.originalTransaction(),
          i.flaggedTransaction(), i.detectedAt(), i.detectedBy(), i.evidenceCounts()), i.detectedAt());
    }
    return snapshots.ensureDue(org).size();
  }

  /**
   * A second, much smaller fictional organization that reuses Acme's facility code, zone code,
   * SKU and transaction ids, to show that business identifiers are scoped per organization.
   */
  @Transactional
  public Result seedSecondOrganization(String slug) {
    var existing = organizations.findBySlug(slug);
    if (existing.isPresent()) return verifyComplete(existing.get(), 4, 1, 0);
    OrganizationContext org = organizations.create(slug, "Nordlicht Freight GmbH (fictional)");
    catalog.addFacility(org, "rtm", "Nordlicht Rotterdam Crossdock", "NL");
    catalog.addZone(org, "rtm", "STO-B", "Storage aisle B", ZoneKind.STORAGE);
    catalog.addProduct(org, "SKU-20193", "Steel Pallet Rack Beam", new BigDecimal("58.00"));
    var ref = new PositionRef("rtm", "STO-B", "SKU-20193");
    catalog.addPosition(org, ref);
    Instant start = Instant.parse("2026-11-01T00:00:00Z");
    events.importHistory(org, List.of(
        new HistoricalEvent(NewInventoryEvent.opening(openingId("rtm", "STO-B", "SKU-20193"), ref, 75, start), start),
        new HistoricalEvent(NewInventoryEvent.movement("TX-88213", EventType.RECEIPT, ref, 30, "PO-51204", Instant.parse("2026-11-30T09:00:00Z"), "Dock terminal N1"),
            Instant.parse("2026-11-30T09:00:00Z")),
        new HistoricalEvent(NewInventoryEvent.movement("TX-88214", EventType.SALE, ref, -12, "SO-90412", Instant.parse("2026-11-30T14:05:03Z"), "ERP integration"),
            Instant.parse("2026-11-30T14:05:03Z")),
        new HistoricalEvent(NewInventoryEvent.movement("TX-88219", EventType.ADJUSTMENT, ref, -2, "ADJ-8821", Instant.parse("2026-11-30T14:12:00Z"), "Maya Chen"),
            Instant.parse("2026-11-30T14:12:00Z"))));
    counts.record(org, NewPhysicalCount.wholeZone("CC-rtm-sto-b-30b", "rtm", "STO-B", 91, Instant.parse("2026-11-30T14:30:00Z"),
        "Cycle count of the whole zone (fictional demo data)"), Instant.parse("2026-11-30T14:30:00Z"));
    return new Result(org, Outcome.SEEDED, 4, 1, 0, 0);
  }

  private Result verifyComplete(OrganizationContext org, long expectedEvents, long expectedCounts, long expectedIncidents) {
    long e = count("inventory_event", org);
    long c = count("physical_count", org);
    long i = count("incident", org);
    if (e != expectedEvents || c != expectedCounts || i != expectedIncidents) {
      throw new IllegalStateException("Organization " + org.slug() + " exists but does not hold the expected development data (" + e + " events, " + c
          + " counts, " + i + " incidents); refusing to modify it");
    }
    return new Result(org, Outcome.ALREADY_PRESENT, e, c, i, 0);
  }

  private long count(String table, OrganizationContext org) {
    return jdbc.sql("select count(*) from " + table + " where organization_id = ?").param(org.organizationId()).query(Long.class).single();
  }
}
