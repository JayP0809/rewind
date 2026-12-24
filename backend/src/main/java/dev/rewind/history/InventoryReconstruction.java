package dev.rewind.history;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.InventoryScope;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.InventoryEventStore;
import dev.rewind.ledger.PositionBalance;
import dev.rewind.ledger.RecordedEvent;
import dev.rewind.organization.OrganizationContext;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Read-only reconstruction of recorded inventory at any boundary, in recorded-sequence order.
 * Runs in a read-only REPEATABLE READ transaction, so every query sees one consistent snapshot of
 * the database; nothing is written.
 */
@Service
@RequiresDatabase
public class InventoryReconstruction {

  public enum Mode {
    /** Start from the latest valid snapshot at or before the boundary, then replay later events. */
    SNAPSHOT_ASSISTED,
    /** Replay every event from the beginning. */
    FULL_REPLAY
  }

  private final JdbcClient jdbc;
  private final PositionAggregates aggregates;
  private final SnapshotService snapshots;
  private final InventoryEventStore events;

  public InventoryReconstruction(JdbcClient jdbc, PositionAggregates aggregates, SnapshotService snapshots, InventoryEventStore events) {
    this.jdbc = jdbc;
    this.aggregates = aggregates;
    this.snapshots = snapshots;
    this.events = events;
  }

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public HistoricalState reconstruct(OrganizationContext org, Boundary boundary, InventoryScope scope) {
    return reconstruct(org, boundary, scope, Mode.SNAPSHOT_ASSISTED);
  }

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public HistoricalState reconstruct(OrganizationContext org, Boundary boundary, InventoryScope scope, Mode mode) {
    long current = events.currentSequence(org);
    if (boundary instanceof Boundary.Opening) {
      return new HistoricalState(boundary, null, current, sorted(aggregates.openings(org, current, scope)),
          new HistoricalState.ReplaySource(null, null, 0, List.of()));
    }
    long sequence = resolve(org, boundary, current);
    SnapshotService.Usable usable = mode == Mode.SNAPSHOT_ASSISTED && sequence > 0
        ? snapshots.latestUsable(org, sequence)
        : new SnapshotService.Usable(null, List.of());
    long from = usable.snapshot() == null ? 0 : usable.snapshot().sequence();
    Map<Long, PositionBalance> merged = new LinkedHashMap<>();
    if (usable.snapshot() != null) {
      for (PositionBalance line : aggregates.snapshotLines(org, usable.snapshot().id(), scope)) merged.put(line.positionId(), line);
    }
    long replayed = 0;
    for (PositionBalance delta : aggregates.events(org, from, sequence, scope)) {
      replayed += delta.eventCount();
      merged.merge(delta.positionId(), delta, InventoryReconstruction::combine);
    }
    var source = new HistoricalState.ReplaySource(usable.snapshot() == null ? null : usable.snapshot().id(),
        usable.snapshot() == null ? null : usable.snapshot().sequence(), replayed, usable.rejected());
    return new HistoricalState(boundary, sequence, current, sorted(List.copyOf(merged.values())), source);
  }

  /** The recorded balance of an event's position immediately before and after the event. */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public EventBalance around(OrganizationContext org, String transactionId) {
    RecordedEvent event = events.find(org, transactionId)
        .orElseThrow(() -> new InvalidBoundaryException("No event " + transactionId + " in this organization"));
    var sums = jdbc.sql("""
            select max(quantity) filter (where event_type = 'opening_balance' and sequence < :seq) as opening_before,
                   coalesce(sum(quantity) filter (where event_type <> 'opening_balance' and sequence < :seq), 0) as net_before
            from inventory_event where organization_id = :org and position_id = :position and sequence <= :seq""")
        .param("org", org.organizationId()).param("position", event.positionId()).param("seq", event.sequence())
        .query((rs, n) -> new Long[] {dev.rewind.catalog.Sql.nullableLong(rs, "opening_before"), rs.getLong("net_before")}).single();
    Long before = sums[0] == null ? null : sums[0] + sums[1];
    Long after = event.type() == EventType.OPENING_BALANCE ? Long.valueOf(event.quantity()) : before == null ? null : before + event.quantity();
    return new EventBalance(event, before, after);
  }

  /** The recorded balance of a position at a boundary and its reading with later compensations. */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public CorrectedBalance corrected(OrganizationContext org, Boundary boundary, dev.rewind.catalog.PositionRef position) {
    long sequence = boundary instanceof Boundary.Opening ? 0 : resolve(org, boundary, events.currentSequence(org));
    long positionId = jdbc.sql("""
            select p.id from inventory_position p
            """ + dev.rewind.catalog.Sql.POSITION_JOINS + """

            where p.organization_id = ? and f.code = ? and z.code = ? and pr.sku = ?""")
        .params(org.organizationId(), position.facility(), position.zone(), position.sku()).query(Long.class).optional()
        .orElseThrow(() -> new InvalidBoundaryException("No inventory position " + position + " in this organization"));
    var sums = jdbc.sql("""
            select max(quantity) filter (where event_type = 'opening_balance') as opening,
                   coalesce(sum(quantity) filter (where event_type <> 'opening_balance'), 0) as net
            from inventory_event where organization_id = ? and position_id = ? and sequence <= ?""")
        .params(org.organizationId(), positionId, sequence)
        .query((rs, n) -> new Long[] {dev.rewind.catalog.Sql.nullableLong(rs, "opening"), rs.getLong("net")}).single();
    Long recorded = sums[0] == null ? null : sums[0] + sums[1];
    record Later(String id, int quantity) {}
    List<Later> later = jdbc.sql("""
            select c.transaction_id, c.quantity from inventory_event c
            join inventory_event t on t.organization_id = c.organization_id and t.id = c.compensates_event_id
            where c.organization_id = ? and c.position_id = ? and c.sequence > ? and t.sequence <= ? order by c.sequence""")
        .params(org.organizationId(), positionId, sequence, sequence)
        .query((rs, n) -> new Later(rs.getString("transaction_id"), rs.getInt("quantity"))).list();
    Long corrected = recorded == null ? null : recorded + later.stream().mapToLong(Later::quantity).sum();
    return new CorrectedBalance(sequence, recorded, corrected, later.stream().map(Later::id).toList());
  }

  /** Resolves a boundary to a recorded sequence, refusing anything outside this organization's history. */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public long resolve(OrganizationContext org, Boundary boundary) {
    return resolve(org, boundary, events.currentSequence(org));
  }

  private long resolve(OrganizationContext org, Boundary boundary, long current) {
    return switch (boundary) {
      case Boundary.Current c -> current;
      case Boundary.AtSequence a -> {
        if (a.sequence() > current) throw new InvalidBoundaryException("Sequence " + a.sequence() + " has not been recorded (latest is " + current + ")");
        yield a.sequence();
      }
      case Boundary.BeforeEvent b -> sequenceOf(org, b.transactionId()) - 1;
      case Boundary.AfterEvent a -> sequenceOf(org, a.transactionId());
      // recorded_at never decreases along the sequence, so the last event recorded by then ends the known prefix.
      case Boundary.AtRecordedTime t -> jdbc.sql("""
              select sequence from inventory_event where organization_id = ? and recorded_at <= ?
              order by recorded_at desc, sequence desc limit 1""")
          .params(org.organizationId(), dev.rewind.catalog.Sql.timestamp(t.recordedAt())).query(Long.class).optional().orElse(0L);
      case Boundary.Opening o -> throw new IllegalArgumentException("The opening state has no single sequence");
    };
  }

  private long sequenceOf(OrganizationContext org, String transactionId) {
    return jdbc.sql("select sequence from inventory_event where organization_id = ? and transaction_id = ?")
        .params(org.organizationId(), transactionId).query(Long.class).optional()
        .orElseThrow(() -> new InvalidBoundaryException("No event " + transactionId + " in this organization"));
  }

  private static PositionBalance combine(PositionBalance base, PositionBalance delta) {
    return new PositionBalance(base.positionId(), base.position(), base.openingQuantity() != null ? base.openingQuantity() : delta.openingQuantity(),
        base.netChange() + delta.netChange(), Math.max(base.lastSequence(), delta.lastSequence()), base.eventCount() + delta.eventCount());
  }

  private static List<PositionBalance> sorted(List<PositionBalance> rows) {
    return rows.stream().sorted(Comparator.comparing((PositionBalance p) -> p.position().facility())
        .thenComparing(p -> p.position().zone()).thenComparing(p -> p.position().sku())).toList();
  }
}
