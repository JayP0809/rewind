package dev.rewind.devdata;

import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * The shared ledger fixture exported from the TypeScript demo (devdata/acme-logistics.v1.json):
 * fictional operational records only, in ledger order. See src/rewind/contracts/ledger-contract.ts.
 */
public record LedgerFixture(String contract, int version, String note, Organization organization, Instant windowStart, Instant clock,
    List<Facility> facilities, List<Zone> zones, List<Product> products, List<OpeningBalance> openingBalances, List<Transaction> transactions,
    List<Count> physicalCounts, List<Incident> incidents) {

  public static final String RESOURCE = "/devdata/acme-logistics.v1.json";

  public record Organization(String slug, String displayName) {}

  public record Facility(String code, String name, String countryCode) {}

  public record Zone(String facility, String code, String name, String kind) {}

  public record Product(String sku, String name, BigDecimal unitCost) {}

  public record OpeningBalance(String facility, String zone, String sku, int quantity) {}

  public record Transaction(String id, String type, String facility, String zone, String sku, int quantity, String documentRef, Instant occurredAt,
      String actor, String counterparty, String compensates) {}

  public record Count(String id, String facility, String zone, int countedUnits, Instant observedAt) {}

  public record Incident(String id, String title, String facility, String zone, String sku, String originalTransaction, String flaggedTransaction,
      Instant detectedAt, String detectedBy, List<String> evidenceCounts) {}

  public static LedgerFixture load() {
    try (InputStream in = LedgerFixture.class.getResourceAsStream(RESOURCE)) {
      if (in == null) throw new IllegalStateException("Missing " + RESOURCE);
      LedgerFixture fixture = JsonMapper.builder().enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES).build().readValue(in, LedgerFixture.class);
      if (!"rewind.ledger-fixture".equals(fixture.contract()) || fixture.version() != 1) throw new IllegalStateException("Unsupported ledger fixture");
      return fixture;
    } catch (IOException e) {
      throw new IllegalStateException("Cannot read " + RESOURCE, e);
    }
  }
}
