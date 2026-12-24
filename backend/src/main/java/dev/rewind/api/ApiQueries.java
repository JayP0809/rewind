package dev.rewind.api;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * Read-only, paged queries for the API. Every query starts from the trusted organization, so a
 * code or reference belonging to another organization simply finds nothing. Internal database
 * ids never leave this class.
 */
@Component
@RequiresDatabase
class ApiQueries {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  record Zone(String code, String name, String kind, boolean holdsStock) {}

  record Facility(String code, String name, String countryCode, List<Zone> zones) {}

  record Product(String sku, String name, BigDecimal unitCost) {}

  /** {@code quantity} is null (unknown, never zero) when no opening balance is recorded. */
  record InventoryItem(String facility, String zone, String sku, String productName, Long openingQuantity, long netChange, Long quantity,
      long version, long eventCount) {}

  record Count(String countRef, String facility, String zone, String sku, String scope, int countedQuantity, Instant observedAt, Instant recordedAt,
      String source) {}

  record AuditItem(long id, Instant recordedAt, String action, String outcome, String actorKind, String actorId, UUID correlationId,
      String idempotencyKey, String transactionId, UUID recoveryId, String incidentRef, Map<String, Object> details) {}

  record RejectionItem(long id, Instant recordedAt, String operation, String reason, boolean retryable, String actorKind, String actorId,
      UUID correlationId, String subject, Map<String, Object> details) {}

  record Slice<T>(List<T> items, long total) {}

  private final JdbcClient jdbc;

  ApiQueries(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  List<Facility> facilities(OrganizationContext org, String code) {
    Map<String, List<Zone>> zones = new LinkedHashMap<>();
    jdbc.sql("""
            select f.code as facility, z.code, z.display_name, z.kind, z.holds_stock from zone z
            join facility f on f.organization_id = z.organization_id and f.id = z.facility_id
            where z.organization_id = ? order by f.code, z.code""")
        .param(org.organizationId())
        .query((rs, n) -> zones.computeIfAbsent(rs.getString("facility"), k -> new java.util.ArrayList<>())
            .add(new Zone(rs.getString("code"), rs.getString("display_name"), rs.getString("kind"), rs.getBoolean("holds_stock"))))
        .list();
    return jdbc.sql("""
            select code, display_name, country_code from facility
            where organization_id = :org and (cast(:code as text) is null or code = :code) order by code""")
        .param("org", org.organizationId()).param("code", code)
        .query((rs, n) -> new Facility(rs.getString("code"), rs.getString("display_name"), rs.getString("country_code"),
            List.copyOf(zones.getOrDefault(rs.getString("code"), List.of()))))
        .list();
  }

  private static final String PRODUCTS = """
      from product where organization_id = :org
        and (cast(:sku as text) is null or sku = :sku)
        and (cast(:match as text) is null or sku ilike :match escape '!' or display_name ilike :match escape '!')""";

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  Slice<Product> products(OrganizationContext org, String sku, String search, long offset, int limit) {
    String match = search == null || search.isBlank() ? null : "%" + search.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    var items = jdbc.sql("select sku, display_name, unit_cost " + PRODUCTS + " order by sku limit :limit offset :offset")
        .param("org", org.organizationId()).param("sku", sku).param("match", match).param("limit", limit).param("offset", offset)
        .query((rs, n) -> new Product(rs.getString("sku"), rs.getString("display_name"), rs.getBigDecimal("unit_cost"))).list();
    long total = jdbc.sql("select count(*) " + PRODUCTS).param("org", org.organizationId()).param("sku", sku).param("match", match)
        .query(Long.class).single();
    return new Slice<>(items, total);
  }

  private static final String POSITIONS = """
      from inventory_position p
      """ + Sql.POSITION_JOINS + """

      left join inventory_balance b on b.organization_id = p.organization_id and b.position_id = p.id
      where p.organization_id = :org and """ + InventoryScope.SQL;

  /** Every registered position, including ones with no recorded history (unknown quantity, version 0). */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  Slice<InventoryItem> inventory(OrganizationContext org, InventoryScope scope, long offset, int limit) {
    var items = scoped(jdbc.sql("""
            select f.code as facility, z.code as zone, pr.sku, pr.display_name, b.opening_quantity, coalesce(b.net_change, 0) as net_change,
                   b.quantity, coalesce(b.last_sequence, 0) as version, coalesce(b.event_count, 0) as event_count
            """ + POSITIONS + " order by f.code, z.code, pr.sku limit :limit offset :offset"), org, scope)
        .param("limit", limit).param("offset", offset)
        .query((rs, n) -> new InventoryItem(rs.getString("facility"), rs.getString("zone"), rs.getString("sku"), rs.getString("display_name"),
            Sql.nullableLong(rs, "opening_quantity"), rs.getLong("net_change"), Sql.nullableLong(rs, "quantity"), rs.getLong("version"),
            rs.getLong("event_count")))
        .list();
    return new Slice<>(items, scoped(jdbc.sql("select count(*) " + POSITIONS), org, scope).query(Long.class).single());
  }

  private static JdbcClient.StatementSpec scoped(JdbcClient.StatementSpec query, OrganizationContext org, InventoryScope scope) {
    return query.param("org", org.organizationId()).param("facility", scope.facility()).param("zone", scope.zone()).param("sku", scope.sku());
  }

  private static final String COUNTS = """
      from physical_count c
      join facility f on f.organization_id = c.organization_id and f.id = c.facility_id
      join zone z on z.organization_id = c.organization_id and z.id = c.zone_id
      left join product pr on pr.organization_id = c.organization_id and pr.id = c.product_id
      where c.organization_id = :org and """ + InventoryScope.SQL;

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  Slice<Count> counts(OrganizationContext org, InventoryScope scope, long offset, int limit) {
    var items = scoped(jdbc.sql("""
            select c.count_ref, f.code as facility, z.code as zone, pr.sku, c.scope, c.counted_quantity, c.observed_at, c.recorded_at, c.source
            """ + COUNTS + " order by c.observed_at desc, c.id desc limit :limit offset :offset"), org, scope)
        .param("limit", limit).param("offset", offset)
        .query((rs, n) -> new Count(rs.getString("count_ref"), rs.getString("facility"), rs.getString("zone"), rs.getString("sku"), rs.getString("scope"),
            rs.getInt("counted_quantity"), Sql.instant(rs, "observed_at"), Sql.instant(rs, "recorded_at"), rs.getString("source")))
        .list();
    return new Slice<>(items, scoped(jdbc.sql("select count(*) " + COUNTS), org, scope).query(Long.class).single());
  }

  private static final String INCIDENTS = """
      from incident i where i.organization_id = :org and (cast(:compensated as boolean) is null or :compensated = exists (
        select 1 from incident_event ie join inventory_event c on c.organization_id = ie.organization_id and c.compensates_event_id = ie.event_id
        where ie.incident_id = i.id and ie.role = 'flagged'))""";

  /** References of incidents, newest detection first; the details come from the incident service. */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  Slice<String> incidentRefs(OrganizationContext org, Boolean compensated, long offset, int limit) {
    var items = jdbc.sql("select i.incident_ref " + INCIDENTS + " order by i.detected_at desc, i.id desc limit :limit offset :offset")
        .param("org", org.organizationId()).param("compensated", compensated, java.sql.Types.BOOLEAN)
        .param("limit", limit).param("offset", offset).query(String.class).list();
    long total = jdbc.sql("select count(*) " + INCIDENTS).param("org", org.organizationId()).param("compensated", compensated, java.sql.Types.BOOLEAN)
        .query(Long.class).single();
    return new Slice<>(items, total);
  }

  private static final String AUDIT = """
      from audit_event a
      left join inventory_event e on e.organization_id = a.organization_id and e.id = a.event_id
      left join incident i on i.organization_id = a.organization_id and i.id = a.incident_id
      where a.organization_id = :org and (cast(:action as text) is null or a.action = :action)""";

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  Slice<AuditItem> audit(OrganizationContext org, String action, long offset, int limit) {
    var items = jdbc.sql("""
            select a.id, a.recorded_at, a.action, a.outcome, a.actor_kind, a.actor_id, a.correlation_id, a.idempotency_key, e.transaction_id,
                   a.recovery_id, i.incident_ref, a.details::text as details
            """ + AUDIT + " order by a.id desc limit :limit offset :offset")
        .param("org", org.organizationId()).param("action", action).param("limit", limit).param("offset", offset)
        .query((rs, n) -> new AuditItem(rs.getLong("id"), Sql.instant(rs, "recorded_at"), rs.getString("action"), rs.getString("outcome"),
            rs.getString("actor_kind"), rs.getString("actor_id"), rs.getObject("correlation_id", UUID.class), rs.getString("idempotency_key"),
            rs.getString("transaction_id"), rs.getObject("recovery_id", UUID.class), rs.getString("incident_ref"), object(rs.getString("details"))))
        .list();
    long total = jdbc.sql("select count(*) " + AUDIT).param("org", org.organizationId()).param("action", action).query(Long.class).single();
    return new Slice<>(items, total);
  }

  /**
   * The stored reason keeps the difference between "missing" and "belongs to another workspace"
   * for server-side investigation; a workspace never learns it, the same as in the response.
   */
  private static final String SHOWN_REASON = "(case when reason = 'CROSS_ORGANIZATION' then 'NOT_FOUND' else reason end)";

  private static final String REJECTIONS = """
      from operation_rejection where organization_id = :org and (cast(:reason as text) is null or\s""" + SHOWN_REASON + " = :reason)";

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  Slice<RejectionItem> rejections(OrganizationContext org, String reason, long offset, int limit) {
    var items = jdbc.sql("""
            select id, recorded_at, operation,\s""" + SHOWN_REASON + """
             as reason, retryable, actor_kind, actor_id, correlation_id, subject, details::text as details
            """ + REJECTIONS + " order by id desc limit :limit offset :offset")
        .param("org", org.organizationId()).param("reason", reason).param("limit", limit).param("offset", offset)
        .query((rs, n) -> new RejectionItem(rs.getLong("id"), Sql.instant(rs, "recorded_at"), rs.getString("operation"), rs.getString("reason"),
            rs.getBoolean("retryable"), rs.getString("actor_kind"), rs.getString("actor_id"), rs.getObject("correlation_id", UUID.class),
            rs.getString("subject"), object(rs.getString("details"))))
        .list();
    long total = jdbc.sql("select count(*) " + REJECTIONS).param("org", org.organizationId()).param("reason", reason).query(Long.class).single();
    return new Slice<>(items, total);
  }


  @SuppressWarnings("unchecked")
  private static Map<String, Object> object(String json) {
    return json == null ? Map.of() : JSON.readValue(json, Map.class);
  }
}
