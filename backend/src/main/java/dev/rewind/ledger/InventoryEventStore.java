package dev.rewind.ledger;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.CatalogService;
import dev.rewind.catalog.PositionRef;
import dev.rewind.catalog.Sql;
import dev.rewind.ledger.LedgerRejectedException.Reason;
import dev.rewind.organization.OrganizationContext;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The append-only operational event store. It can append and read; it has no update or delete
 * operation, and the runtime database role could not perform one anyway.
 *
 * <p>Each append runs in one transaction that inserts the event (the database assigns the
 * recorded sequence and checks the invariants) and updates the current projection. Either both
 * persist or neither does. A batch is all-or-nothing.
 */
@Service
@RequiresDatabase
public class InventoryEventStore {

  static final String SELECT = """
      select e.id, e.sequence, e.transaction_id, e.event_type, e.schema_version, e.position_id, f.code as facility, z.code as zone, pr.sku,
             e.quantity, e.document_ref, e.occurred_at, e.recorded_at, e.reported_actor, e.counterparty, t.transaction_id as compensates
      from inventory_event e
      join inventory_position p on p.organization_id = e.organization_id and p.id = e.position_id
      """ + Sql.POSITION_JOINS + """

      left join inventory_event t on t.organization_id = e.organization_id and t.id = e.compensates_event_id
      """;

  private final JdbcClient jdbc;
  private final CatalogService catalog;
  private final InventoryProjection projection;

  public InventoryEventStore(JdbcClient jdbc, CatalogService catalog, InventoryProjection projection) {
    this.jdbc = jdbc;
    this.catalog = catalog;
    this.projection = projection;
  }

  /** Appends a live event. The database records it at its own current time. */
  @Transactional
  public RecordedEvent append(OrganizationContext org, NewInventoryEvent event) {
    return appendOne(org, event, null, new HashMap<>());
  }

  /** Appends live events in order, all or nothing. */
  @Transactional
  public List<RecordedEvent> appendAll(OrganizationContext org, List<NewInventoryEvent> events) {
    Map<PositionRef, Long> positions = new HashMap<>();
    List<RecordedEvent> out = new ArrayList<>(events.size());
    for (NewInventoryEvent event : events) out.add(appendOne(org, event, null, positions));
    return out;
  }

  /** Appends events that were recorded earlier at known times, in order, all or nothing. */
  @Transactional
  public List<RecordedEvent> importHistory(OrganizationContext org, List<HistoricalEvent> events) {
    Map<PositionRef, Long> positions = new HashMap<>();
    List<RecordedEvent> out = new ArrayList<>(events.size());
    for (HistoricalEvent h : events) out.add(appendOne(org, h.event(), h.recordedAt(), positions));
    return out;
  }

  @Transactional(readOnly = true)
  public Optional<RecordedEvent> find(OrganizationContext org, String transactionId) {
    return jdbc.sql(SELECT + "where e.organization_id = ? and e.transaction_id = ?")
        .params(org.organizationId(), transactionId).query(InventoryEventStore::map).optional();
  }

  /** Events with afterSequence &lt; sequence &lt;= throughSequence, in recorded order. */
  @Transactional(readOnly = true)
  public List<RecordedEvent> events(OrganizationContext org, long afterSequence, long throughSequence) {
    return jdbc.sql(SELECT + "where e.organization_id = ? and e.sequence > ? and e.sequence <= ? order by e.sequence")
        .params(org.organizationId(), afterSequence, throughSequence).query(InventoryEventStore::map).list();
  }

  /** Optional filters for a page of events; a null value does not filter. */
  public record EventFilter(String facility, String zone, String sku, EventType type, String documentRef, Instant occurredFrom, Instant occurredTo,
      long throughSequence, boolean newestFirst) {}

  private static final String FILTER = """
      where e.organization_id = :org and e.sequence <= :through
        and (cast(:facility as text) is null or f.code = :facility)
        and (cast(:zone as text) is null or z.code = :zone)
        and (cast(:sku as text) is null or pr.sku = :sku)
        and (cast(:type as text) is null or e.event_type = :type)
        and (cast(:document as text) is null or e.document_ref = :document)
        and (cast(:from as timestamptz) is null or e.occurred_at >= :from)
        and (cast(:to as timestamptz) is null or e.occurred_at <= :to)
      """;

  /** One page of events in recorded order. */
  @Transactional(readOnly = true)
  public List<RecordedEvent> page(OrganizationContext org, EventFilter filter, long offset, int limit) {
    return filtered(jdbc.sql(SELECT + FILTER + "order by e.sequence " + (filter.newestFirst() ? "desc" : "asc") + " limit :limit offset :offset"), org, filter)
        .param("limit", limit).param("offset", offset).query(InventoryEventStore::map).list();
  }

  @Transactional(readOnly = true)
  public long count(OrganizationContext org, EventFilter filter) {
    return filtered(jdbc.sql("select count(*) from (" + SELECT + FILTER + ") matching"), org, filter).query(Long.class).single();
  }

  private static JdbcClient.StatementSpec filtered(JdbcClient.StatementSpec query, OrganizationContext org, EventFilter filter) {
    return query.param("org", org.organizationId()).param("through", filter.throughSequence())
        .param("facility", filter.facility()).param("zone", filter.zone()).param("sku", filter.sku())
        .param("type", filter.type() == null ? null : filter.type().dbValue())
        .param("document", filter.documentRef())
        .param("from", Sql.timestamp(filter.occurredFrom())).param("to", Sql.timestamp(filter.occurredTo()));
  }

  /** The latest recorded sequence of the organization (0 before its first event). */
  @Transactional(readOnly = true)
  public long currentSequence(OrganizationContext org) {
    return jdbc.sql("select last_sequence from event_stream where organization_id = ?").param(org.organizationId()).query(Long.class).single();
  }

  private RecordedEvent appendOne(OrganizationContext org, NewInventoryEvent event, Instant recordedAt, Map<PositionRef, Long> positions) {
    Long positionId = positions.get(event.position());
    if (positionId == null) {
      positionId = catalog.positionId(org, event.position())
          .orElseThrow(() -> new LedgerRejectedException(Reason.UNKNOWN_POSITION, "No inventory position " + event.position() + " in this organization"));
      positions.put(event.position(), positionId);
    }
    Long target = null;
    if (event.compensatesTransactionId() != null) {
      target = jdbc.sql("select id from inventory_event where organization_id = ? and transaction_id = ?")
          .params(org.organizationId(), event.compensatesTransactionId()).query(Long.class).optional()
          .orElseThrow(() -> new LedgerRejectedException(Reason.UNKNOWN_COMPENSATION_TARGET, "No event " + event.compensatesTransactionId() + " to compensate in this organization"));
    }
    Assigned assigned;
    try {
      assigned = jdbc.sql("""
              insert into inventory_event (organization_id, transaction_id, event_type, schema_version, position_id, quantity, document_ref,
                                           occurred_at, recorded_at, reported_actor, counterparty, compensates_event_id)
              values (:org, :transaction, :type, :version, :position, :quantity, :document, :occurred, :recorded, :actor, :counterparty, :target)
              returning id, sequence, recorded_at""")
          .param("org", org.organizationId())
          .param("transaction", event.transactionId())
          .param("type", event.type().dbValue())
          .param("version", NewInventoryEvent.SCHEMA_VERSION)
          .param("position", positionId)
          .param("quantity", event.quantity())
          .param("document", event.documentRef())
          .param("occurred", Sql.timestamp(event.occurredAt()))
          .param("recorded", Sql.timestamp(recordedAt))
          .param("actor", event.reportedActor())
          .param("counterparty", event.counterparty())
          .param("target", target, java.sql.Types.BIGINT)
          .query((rs, n) -> new Assigned(rs.getLong("id"), rs.getLong("sequence"), Sql.instant(rs, "recorded_at")))
          .single();
    } catch (DataIntegrityViolationException e) {
      throw translate(e);
    }
    RecordedEvent recorded = new RecordedEvent(assigned.id(), assigned.sequence(), event.transactionId(), event.type(), NewInventoryEvent.SCHEMA_VERSION, positionId,
        event.position(), event.quantity(), event.documentRef(), event.occurredAt(), assigned.recordedAt(), event.reportedActor(), event.counterparty(),
        event.compensatesTransactionId());
    projection.apply(org, recorded);
    return recorded;
  }

  private record Assigned(long id, long sequence, Instant recordedAt) {}

  static RecordedEvent map(ResultSet rs, int row) throws SQLException {
    return new RecordedEvent(rs.getLong("id"), rs.getLong("sequence"), rs.getString("transaction_id"), EventType.fromDb(rs.getString("event_type")),
        rs.getInt("schema_version"), rs.getLong("position_id"), Sql.position(rs), rs.getInt("quantity"), rs.getString("document_ref"),
        Sql.instant(rs, "occurred_at"), Sql.instant(rs, "recorded_at"), rs.getString("reported_actor"), rs.getString("counterparty"), rs.getString("compensates"));
  }

  static LedgerRejectedException translate(DataIntegrityViolationException e) {
    String m = String.valueOf(e.getMostSpecificCause().getMessage());
    Reason reason;
    if (m.contains("inventory_event_transaction_id_unique")) reason = Reason.DUPLICATE_TRANSACTION_ID;
    else if (m.contains("must be the first event")) reason = Reason.OPENING_NOT_FIRST;
    else if (m.contains("inventory_event_one_opening")) reason = Reason.DUPLICATE_OPENING;
    else if (m.contains("inventory_event_one_compensation")) reason = Reason.ALREADY_COMPENSATED;
    else if (m.contains("compensat")) reason = Reason.COMPENSATION_INVALID;
    else if (m.contains("earlier than the latest recorded")) reason = Reason.RECORDED_OUT_OF_ORDER;
    else if (m.contains("inventory_event_occurred_not_after_recorded")) reason = Reason.OCCURRED_AFTER_RECORDED;
    else reason = Reason.INTEGRITY;
    return new LedgerRejectedException(reason, m.lines().findFirst().orElse(m), e);
  }
}
