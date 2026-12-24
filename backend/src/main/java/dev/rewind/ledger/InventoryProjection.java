package dev.rewind.ledger;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The current inventory projection (table inventory_balance). Derived from the event store:
 * updated in the same transaction as each append, and rebuildable from the events at any time.
 */
@Component
@RequiresDatabase
public class InventoryProjection {

  private final JdbcClient jdbc;

  public InventoryProjection(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /**
   * Applies one recorded event. Must run inside the append transaction, so the event and the
   * projection change commit or roll back together. Refuses an event at or below the
   * position's last applied sequence, which would mean the projection is out of step.
   */
  @Transactional(propagation = Propagation.MANDATORY)
  public void apply(OrganizationContext org, RecordedEvent event) {
    boolean opening = event.type() == EventType.OPENING_BALANCE;
    int changed = jdbc.sql("""
            insert into inventory_balance as b (organization_id, position_id, opening_quantity, net_change, last_sequence, event_count)
            values (:org, :position, :opening, :net, :sequence, 1)
            on conflict (organization_id, position_id) do update set
              opening_quantity = coalesce(excluded.opening_quantity, b.opening_quantity),
              net_change = b.net_change + excluded.net_change,
              last_sequence = excluded.last_sequence,
              event_count = b.event_count + 1
            where b.last_sequence < excluded.last_sequence""")
        .param("org", org.organizationId())
        .param("position", event.positionId())
        .param("opening", opening ? (Long) (long) event.quantity() : null, java.sql.Types.BIGINT)
        .param("net", opening ? 0L : (long) event.quantity())
        .param("sequence", event.sequence())
        .update();
    if (changed != 1) {
      throw new IllegalStateException("Projection for position " + event.positionId() + " is already at or past sequence " + event.sequence());
    }
  }

  @Transactional(readOnly = true)
  public List<PositionBalance> balances(OrganizationContext org, InventoryScope scope) {
    return jdbc.sql("""
            select b.position_id, f.code as facility, z.code as zone, pr.sku, b.opening_quantity, b.net_change, b.last_sequence, b.event_count
            from inventory_balance b
            join inventory_position p on p.organization_id = b.organization_id and p.id = b.position_id
            """ + Sql.POSITION_JOINS + """

            where b.organization_id = :org and """ + InventoryScope.SQL + """

            order by f.code, z.code, pr.sku""")
        .param("org", org.organizationId())
        .param("facility", scope.facility())
        .param("zone", scope.zone())
        .param("sku", scope.sku())
        .query((rs, n) -> new PositionBalance(rs.getLong("position_id"), Sql.position(rs), Sql.nullableLong(rs, "opening_quantity"),
            rs.getLong("net_change"), rs.getLong("last_sequence"), rs.getLong("event_count")))
        .list();
  }

  public record RebuildResult(long throughSequence, int removedRows, int writtenRows) {}

  /**
   * Recomputes the organization's projection from its events. Locks the organization's event
   * stream first, so no append can interleave; appends wait until the rebuild commits.
   */
  @Transactional
  public RebuildResult rebuild(OrganizationContext org) {
    long through = jdbc.sql("select lock_event_stream(?)").param(org.organizationId()).query(Long.class).single();
    int removed = jdbc.sql("delete from inventory_balance where organization_id = ?").param(org.organizationId()).update();
    int written = jdbc.sql("""
            insert into inventory_balance (organization_id, position_id, opening_quantity, net_change, last_sequence, event_count)
            select organization_id, position_id,
                   max(quantity) filter (where event_type = 'opening_balance'),
                   coalesce(sum(quantity) filter (where event_type <> 'opening_balance'), 0),
                   max(sequence), count(*)
            from inventory_event where organization_id = ? group by organization_id, position_id""")
        .param(org.organizationId()).update();
    return new RebuildResult(through, removed, written);
  }

  /** Positions whose projected row differs from a full replay of the events (empty when consistent). */
  @Transactional(readOnly = true)
  public List<Long> inconsistentPositions(OrganizationContext org) {
    return jdbc.sql("""
            with replay as (
              select position_id,
                     max(quantity) filter (where event_type = 'opening_balance') as opening_quantity,
                     coalesce(sum(quantity) filter (where event_type <> 'opening_balance'), 0) as net_change,
                     max(sequence) as last_sequence, count(*) as event_count
              from inventory_event where organization_id = :org group by position_id),
            projected as (select * from inventory_balance where organization_id = :org)
            select coalesce(r.position_id, p.position_id) from replay r full join projected p on p.position_id = r.position_id
            where r.position_id is null or p.position_id is null
               or r.opening_quantity is distinct from p.opening_quantity or r.net_change <> p.net_change
               or r.last_sequence <> p.last_sequence or r.event_count <> p.event_count
            order by 1""")
        .param("org", org.organizationId()).query(Long.class).list();
  }
}
