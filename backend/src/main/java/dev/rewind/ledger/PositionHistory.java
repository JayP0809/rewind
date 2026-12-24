package dev.rewind.ledger;

import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Balances of one position computed from its events (not the projection), for commands and
 * recovery that must decide on authoritative data. Runs in the caller's transaction.
 */
@Component
@RequiresDatabase
public class PositionHistory {

  /**
   * A position's state. {@code version} is the sequence of its latest event (0 when it has
   * none): the optimistic concurrency version of the position. {@code balance} is null when no
   * opening balance is recorded.
   */
  public record State(Long opening, long netChange, long version, long eventCount) {
    public Long balance() {
      return opening == null ? null : opening + netChange;
    }
  }

  private final JdbcClient jdbc;

  public PositionHistory(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** State including every event with sequence <= throughSequence. */
  public State through(OrganizationContext org, long positionId, long throughSequence) {
    return jdbc.sql("""
            select max(quantity) filter (where event_type = 'opening_balance') as opening,
                   coalesce(sum(quantity) filter (where event_type <> 'opening_balance'), 0) as net,
                   coalesce(max(sequence), 0) as version, count(*) as events
            from inventory_event where organization_id = ? and position_id = ? and sequence <= ?""")
        .params(org.organizationId(), positionId, throughSequence)
        .query((rs, n) -> new State(Sql.nullableLong(rs, "opening"), rs.getLong("net"), rs.getLong("version"), rs.getLong("events")))
        .single();
  }

  public State current(OrganizationContext org, long positionId) {
    return through(org, positionId, Long.MAX_VALUE);
  }

  /** The ledger as it was known at a moment: every event recorded at or before it. */
  public State recordedBy(OrganizationContext org, long positionId, Instant moment) {
    return jdbc.sql("""
            select max(quantity) filter (where event_type = 'opening_balance') as opening,
                   coalesce(sum(quantity) filter (where event_type <> 'opening_balance'), 0) as net,
                   coalesce(max(sequence), 0) as version, count(*) as events
            from inventory_event where organization_id = ? and position_id = ? and recorded_at <= ?""")
        .params(org.organizationId(), positionId, Sql.timestamp(moment))
        .query((rs, n) -> new State(Sql.nullableLong(rs, "opening"), rs.getLong("net"), rs.getLong("version"), rs.getLong("events")))
        .single();
  }

  /** The database clock, so command times can never be later than the recorded time. */
  public Instant serverTime() {
    return jdbc.sql("select clock_timestamp()").query((rs, n) -> Sql.instant(rs, "clock_timestamp")).single();
  }
}
