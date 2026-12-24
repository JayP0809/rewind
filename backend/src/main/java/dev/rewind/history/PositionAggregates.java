package dev.rewind.history;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.Sql;
import dev.rewind.ledger.PositionBalance;
import dev.rewind.organization.OrganizationContext;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/** Per-position aggregates over events and snapshot lines. Callers provide the transaction. */
@Component
@RequiresDatabase
class PositionAggregates {

  private static final String SELECT = "select p.id as position_id, f.code as facility, z.code as zone, pr.sku, ";

  private final JdbcClient jdbc;

  PositionAggregates(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Aggregates of the events with after &lt; sequence &lt;= through, for positions in scope. */
  List<PositionBalance> events(OrganizationContext org, long after, long through, InventoryScope scope) {
    return jdbc.sql(SELECT + """
            max(e.quantity) filter (where e.event_type = 'opening_balance') as opening_quantity,
            coalesce(sum(e.quantity) filter (where e.event_type <> 'opening_balance'), 0) as net_change,
            max(e.sequence) as last_sequence, count(*) as event_count
            from inventory_event e
            join inventory_position p on p.organization_id = e.organization_id and p.id = e.position_id
            """ + Sql.POSITION_JOINS + """

            where e.organization_id = :org and e.sequence > :after and e.sequence <= :through and """ + InventoryScope.SQL + """

            group by p.id, f.code, z.code, pr.sku""")
        .param("org", org.organizationId()).param("after", after).param("through", through)
        .param("facility", scope.facility()).param("zone", scope.zone()).param("sku", scope.sku())
        .query(PositionAggregates::map).list();
  }

  /** Lines of one snapshot, for positions in scope. */
  List<PositionBalance> snapshotLines(OrganizationContext org, long snapshotId, InventoryScope scope) {
    return jdbc.sql(SELECT + """
            l.opening_quantity, l.net_change, l.last_sequence, l.event_count
            from inventory_snapshot_line l
            join inventory_position p on p.organization_id = l.organization_id and p.id = l.position_id
            """ + Sql.POSITION_JOINS + """

            where l.organization_id = :org and l.snapshot_id = :snapshot and """ + InventoryScope.SQL)
        .param("org", org.organizationId()).param("snapshot", snapshotId)
        .param("facility", scope.facility()).param("zone", scope.zone()).param("sku", scope.sku())
        .query(PositionAggregates::map).list();
  }

  /** Each position with history through `through`, at its opening balance only. */
  List<PositionBalance> openings(OrganizationContext org, long through, InventoryScope scope) {
    return jdbc.sql(SELECT + """
            max(e.quantity) filter (where e.event_type = 'opening_balance') as opening_quantity,
            0 as net_change,
            coalesce(max(e.sequence) filter (where e.event_type = 'opening_balance'), 0) as last_sequence,
            count(*) filter (where e.event_type = 'opening_balance') as event_count
            from inventory_event e
            join inventory_position p on p.organization_id = e.organization_id and p.id = e.position_id
            """ + Sql.POSITION_JOINS + """

            where e.organization_id = :org and e.sequence <= :through and """ + InventoryScope.SQL + """

            group by p.id, f.code, z.code, pr.sku""")
        .param("org", org.organizationId()).param("through", through)
        .param("facility", scope.facility()).param("zone", scope.zone()).param("sku", scope.sku())
        .query(PositionAggregates::map).list();
  }

  private static PositionBalance map(ResultSet rs, int row) throws SQLException {
    return new PositionBalance(rs.getLong("position_id"), Sql.position(rs), Sql.nullableLong(rs, "opening_quantity"), rs.getLong("net_change"),
        rs.getLong("last_sequence"), rs.getLong("event_count"));
  }
}
