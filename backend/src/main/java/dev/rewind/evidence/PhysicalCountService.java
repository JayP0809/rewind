package dev.rewind.evidence;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Records physical counts, apart from the ledger. Recording a count never appends an event or
 * changes a balance, and counts are append-only, so a later compensation cannot change one.
 */
@Service
@RequiresDatabase
public class PhysicalCountService {

  private static final String SELECT = """
      select c.id, c.count_ref, f.code as facility, z.code as zone, pr.sku, c.scope, c.counted_quantity, c.observed_at, c.recorded_at, c.source
      from physical_count c
      join facility f on f.organization_id = c.organization_id and f.id = c.facility_id
      join zone z on z.organization_id = c.organization_id and z.id = c.zone_id
      left join product pr on pr.organization_id = c.organization_id and pr.id = c.product_id
      """;

  private final JdbcClient jdbc;
  private final dev.rewind.ledger.StreamLock streamLock;

  public PhysicalCountService(JdbcClient jdbc, dev.rewind.ledger.StreamLock streamLock) {
    this.jdbc = jdbc;
    this.streamLock = streamLock;
  }

  @Transactional
  public PhysicalCount record(OrganizationContext org, NewPhysicalCount count) {
    return record(org, count, null);
  }

  /** Records a count; `recordedAt` is for counts recorded earlier by another system (null means now). */
  @Transactional
  public PhysicalCount record(OrganizationContext org, NewPhysicalCount count, Instant recordedAt) {
    // New evidence can invalidate a recovery preview, so counts serialize with the other writes
    // of the organization (lock order: the stream lock first).
    streamLock.lock(org);
    var zone = jdbc.sql("""
            select z.id as zone_id, z.facility_id from zone z join facility f on f.organization_id = z.organization_id and f.id = z.facility_id
            where z.organization_id = ? and f.code = ? and z.code = ?""")
        .params(org.organizationId(), count.facility(), count.zone())
        .query((rs, n) -> new long[] {rs.getLong("zone_id"), rs.getLong("facility_id")}).optional()
        .orElseThrow(() -> new IllegalArgumentException("Unknown zone " + count.facility() + "/" + count.zone()));
    Long productId = count.sku() == null ? null
        : jdbc.sql("select id from product where organization_id = ? and sku = ?").params(org.organizationId(), count.sku()).query(Long.class).optional()
            .orElseThrow(() -> new IllegalArgumentException("Unknown SKU " + count.sku()));
    long id = jdbc.sql("""
            insert into physical_count (organization_id, count_ref, facility_id, zone_id, product_id, scope, counted_quantity, observed_at, recorded_at, source)
            values (:org, :ref, :facility, :zone, :product, :scope, :quantity, :observed, coalesce(:recorded, now()), :source) returning id""")
        .param("org", org.organizationId()).param("ref", count.countRef()).param("facility", zone[1]).param("zone", zone[0])
        .param("product", productId, java.sql.Types.BIGINT).param("scope", productId == null ? "zone" : "position")
        .param("quantity", count.countedQuantity()).param("observed", Sql.timestamp(count.observedAt()))
        .param("recorded", Sql.timestamp(recordedAt)).param("source", count.source())
        .query(Long.class).single();
    return jdbc.sql(SELECT + "where c.id = ?").param(id).query(PhysicalCountService::map).single();
  }

  @Transactional(readOnly = true)
  public Optional<PhysicalCount> find(OrganizationContext org, String countRef) {
    return jdbc.sql(SELECT + "where c.organization_id = ? and c.count_ref = ?").params(org.organizationId(), countRef).query(PhysicalCountService::map).optional();
  }

  /** Counts of one zone, oldest first. */
  @Transactional(readOnly = true)
  public List<PhysicalCount> forZone(OrganizationContext org, String facility, String zone) {
    return jdbc.sql(SELECT + "where c.organization_id = ? and f.code = ? and z.code = ? order by c.observed_at, c.count_ref")
        .params(org.organizationId(), facility, zone).query(PhysicalCountService::map).list();
  }

  static PhysicalCount map(java.sql.ResultSet rs, int row) throws java.sql.SQLException {
    return new PhysicalCount(rs.getLong("id"), rs.getString("count_ref"), rs.getString("facility"), rs.getString("zone"), rs.getString("sku"),
        rs.getString("scope"), rs.getInt("counted_quantity"), Sql.instant(rs, "observed_at"), Sql.instant(rs, "recorded_at"), rs.getString("source"));
  }
}
