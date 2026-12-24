package dev.rewind.incident;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.CatalogService;
import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Persists detected incidents with their flagged events and evidence, in one transaction. The
 * database guarantees both events belong to the incident's own position and organization.
 */
@Service
@RequiresDatabase
public class IncidentService {

  private final JdbcClient jdbc;
  private final CatalogService catalog;
  private final dev.rewind.ledger.StreamLock streamLock;

  public IncidentService(JdbcClient jdbc, CatalogService catalog, dev.rewind.ledger.StreamLock streamLock) {
    this.jdbc = jdbc;
    this.catalog = catalog;
    this.streamLock = streamLock;
  }

  @Transactional
  public IncidentRecord record(OrganizationContext org, NewIncident incident) {
    return record(org, incident, null);
  }

  @Transactional
  public IncidentRecord record(OrganizationContext org, NewIncident incident, Instant recordedAt) {
    streamLock.lock(org); // Lock order: the stream lock first.
    long positionId = catalog.positionId(org, incident.position())
        .orElseThrow(() -> new IllegalArgumentException("No inventory position " + incident.position() + " in this organization"));
    long id = jdbc.sql("""
            insert into incident (organization_id, incident_ref, kind, title, position_id, detected_at, detected_by, recorded_at)
            values (:org, :ref, 'duplicate_posting', :title, :position, :detected, :by, coalesce(:recorded, now())) returning id""")
        .param("org", org.organizationId()).param("ref", incident.incidentRef()).param("title", incident.title()).param("position", positionId)
        .param("detected", Sql.timestamp(incident.detectedAt())).param("by", incident.detectedBy()).param("recorded", Sql.timestamp(recordedAt))
        .query(Long.class).single();
    link(org, id, positionId, incident.originalTransactionId(), "original");
    link(org, id, positionId, incident.flaggedTransactionId(), "flagged");
    for (String countRef : incident.evidenceCountRefs()) {
      long countId = jdbc.sql("select id from physical_count where organization_id = ? and count_ref = ?").params(org.organizationId(), countRef)
          .query(Long.class).optional().orElseThrow(() -> new IllegalArgumentException("No physical count " + countRef + " in this organization"));
      jdbc.sql("insert into incident_count (organization_id, incident_id, count_id) values (?, ?, ?)").params(org.organizationId(), id, countId).update();
    }
    return find(org, incident.incidentRef()).orElseThrow();
  }

  private void link(OrganizationContext org, long incidentId, long positionId, String transactionId, String role) {
    long eventId = jdbc.sql("select id from inventory_event where organization_id = ? and transaction_id = ?").params(org.organizationId(), transactionId)
        .query(Long.class).optional().orElseThrow(() -> new IllegalArgumentException("No event " + transactionId + " in this organization"));
    jdbc.sql("insert into incident_event (organization_id, incident_id, position_id, event_id, role) values (?, ?, ?, ?, ?)")
        .params(org.organizationId(), incidentId, positionId, eventId, role).update();
  }

  @Transactional(readOnly = true)
  public Optional<IncidentRecord> find(OrganizationContext org, String incidentRef) {
    return jdbc.sql("""
            select i.id, i.incident_ref, i.kind, i.title, f.code as facility, z.code as zone, pr.sku, i.detected_at, i.detected_by, i.recorded_at,
                   (select e.transaction_id from incident_event ie join inventory_event e on e.organization_id = ie.organization_id and e.id = ie.event_id
                     where ie.incident_id = i.id and ie.role = 'original') as original,
                   (select e.transaction_id from incident_event ie join inventory_event e on e.organization_id = ie.organization_id and e.id = ie.event_id
                     where ie.incident_id = i.id and ie.role = 'flagged') as flagged,
                   (select c.transaction_id from incident_event ie join inventory_event c on c.organization_id = ie.organization_id and c.compensates_event_id = ie.event_id
                     where ie.incident_id = i.id and ie.role = 'flagged') as compensated_by
            from incident i
            join inventory_position p on p.organization_id = i.organization_id and p.id = i.position_id
            """ + Sql.POSITION_JOINS + """

            where i.organization_id = ? and i.incident_ref = ?""")
        .params(org.organizationId(), incidentRef)
        .query((rs, n) -> {
          long id = rs.getLong("id");
          List<String> evidence = jdbc.sql("""
                  select c.count_ref from incident_count ic join physical_count c on c.organization_id = ic.organization_id and c.id = ic.count_id
                  where ic.incident_id = ? order by c.observed_at, c.count_ref""").param(id).query(String.class).list();
          String compensatedBy = rs.getString("compensated_by");
          return new IncidentRecord(rs.getString("incident_ref"), rs.getString("kind"), rs.getString("title"), Sql.position(rs), rs.getString("original"),
              rs.getString("flagged"), Sql.instant(rs, "detected_at"), rs.getString("detected_by"), Sql.instant(rs, "recorded_at"), evidence,
              compensatedBy == null ? IncidentRecord.Status.OPEN : IncidentRecord.Status.COMPENSATED, compensatedBy);
        })
        .optional();
  }
}
