package dev.rewind.recovery;

import dev.rewind.catalog.PositionRef;
import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * The duplicate-posting rule, ported from the browser demo (detectDuplicatePostings): two
 * movements of the same position with the same document reference and quantity, consecutive in
 * occurred order, at most five minutes apart. Openings and compensations never count.
 */
@Component
@RequiresDatabase
public class DuplicatePostingDetector {

  public record Pair(String originalTransactionId, String duplicateTransactionId, PositionRef position, long originalEventId, long duplicateEventId,
      boolean compensated) {}

  private static final String PAIRS = """
      select x.prev_id, x.prev_txn, x.id, x.transaction_id, f.code as facility, z.code as zone, pr.sku,
             exists (select 1 from inventory_event c where c.organization_id = x.organization_id and c.compensates_event_id = x.id) as compensated
      from (
        select e.organization_id, e.id, e.transaction_id, e.position_id, e.occurred_at, e.sequence,
               lag(e.id) over w as prev_id, lag(e.transaction_id) over w as prev_txn, lag(e.occurred_at) over w as prev_at
        from inventory_event e
        where e.organization_id = :org and e.event_type not in ('opening_balance', 'compensation')
          and (cast(:position as bigint) is null or e.position_id = :position)
        window w as (partition by e.position_id, e.document_ref, e.quantity order by e.occurred_at, e.sequence)
      ) x
      join inventory_position p on p.organization_id = x.organization_id and p.id = x.position_id
      """ + Sql.POSITION_JOINS + """

      where x.prev_id is not null and x.occurred_at - x.prev_at <= interval '5 minutes'
      order by x.occurred_at, x.sequence""";

  private final JdbcClient jdbc;

  public DuplicatePostingDetector(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  @Transactional(readOnly = true)
  public List<Pair> pairs(OrganizationContext org) {
    return query(org, null);
  }

  /** Whether the rule pairs exactly these two events (runs in the caller's transaction). */
  boolean confirms(OrganizationContext org, long positionId, long originalEventId, long flaggedEventId) {
    return query(org, positionId).stream().anyMatch(p -> p.originalEventId() == originalEventId && p.duplicateEventId() == flaggedEventId);
  }

  private List<Pair> query(OrganizationContext org, Long positionId) {
    return jdbc.sql(PAIRS).param("org", org.organizationId()).param("position", positionId, java.sql.Types.BIGINT)
        .query((rs, n) -> new Pair(rs.getString("prev_txn"), rs.getString("transaction_id"), Sql.position(rs), rs.getLong("prev_id"), rs.getLong("id"),
            rs.getBoolean("compensated")))
        .list();
  }
}
