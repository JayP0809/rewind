package dev.rewind.catalog;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.organization.OrganizationContext;
import java.math.BigDecimal;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Facilities, zones, products and inventory positions of one organization. Every lookup is
 * scoped by the trusted organization, so another organization's codes simply do not resolve.
 */
@Service
@RequiresDatabase
public class CatalogService {

  private final JdbcClient jdbc;

  public CatalogService(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  @Transactional
  public long addFacility(OrganizationContext org, String code, String displayName, String countryCode) {
    return jdbc.sql("insert into facility (organization_id, code, display_name, country_code) values (?, ?, ?, ?) returning id")
        .params(org.organizationId(), code, displayName, countryCode).query(Long.class).single();
  }

  @Transactional
  public long addZone(OrganizationContext org, String facilityCode, String code, String displayName, ZoneKind kind) {
    long facilityId = facilityId(org, facilityCode).orElseThrow(() -> new IllegalArgumentException("Unknown facility " + facilityCode));
    return jdbc.sql("insert into zone (organization_id, facility_id, code, display_name, kind) values (?, ?, ?, ?, ?) returning id")
        .params(org.organizationId(), facilityId, code, displayName, kind.dbValue()).query(Long.class).single();
  }

  @Transactional
  public long addProduct(OrganizationContext org, String sku, String displayName, BigDecimal unitCost) {
    return jdbc.sql("insert into product (organization_id, sku, display_name, unit_cost) values (?, ?, ?, ?) returning id")
        .params(org.organizationId(), sku, displayName, unitCost).query(Long.class).single();
  }

  /** Registers a SKU in a stock zone. The database refuses activity zones and other organizations' rows. */
  @Transactional
  public long addPosition(OrganizationContext org, PositionRef ref) {
    var zone = jdbc.sql("""
            select z.id as zone_id, z.facility_id from zone z join facility f on f.organization_id = z.organization_id and f.id = z.facility_id
            where z.organization_id = ? and f.code = ? and z.code = ?""")
        .params(org.organizationId(), ref.facility(), ref.zone())
        .query((rs, n) -> new long[] {rs.getLong("zone_id"), rs.getLong("facility_id")}).optional()
        .orElseThrow(() -> new IllegalArgumentException("Unknown zone " + ref.facility() + "/" + ref.zone()));
    long productId = jdbc.sql("select id from product where organization_id = ? and sku = ?").params(org.organizationId(), ref.sku())
        .query(Long.class).optional().orElseThrow(() -> new IllegalArgumentException("Unknown SKU " + ref.sku()));
    return jdbc.sql("insert into inventory_position (organization_id, facility_id, zone_id, product_id) values (?, ?, ?, ?) returning id")
        .params(org.organizationId(), zone[1], zone[0], productId).query(Long.class).single();
  }

  @Transactional(readOnly = true)
  public Optional<Long> facilityId(OrganizationContext org, String code) {
    return jdbc.sql("select id from facility where organization_id = ? and code = ?").params(org.organizationId(), code).query(Long.class).optional();
  }

  @Transactional(readOnly = true)
  public Optional<Long> positionId(OrganizationContext org, PositionRef ref) {
    return jdbc.sql("""
            select p.id from inventory_position p
            join facility f on f.organization_id = p.organization_id and f.id = p.facility_id
            join zone z on z.organization_id = p.organization_id and z.id = p.zone_id
            join product pr on pr.organization_id = p.organization_id and pr.id = p.product_id
            where p.organization_id = ? and f.code = ? and z.code = ? and pr.sku = ?""")
        .params(org.organizationId(), ref.facility(), ref.zone(), ref.sku()).query(Long.class).optional();
  }
}
