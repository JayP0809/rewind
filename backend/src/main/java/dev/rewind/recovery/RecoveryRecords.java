package dev.rewind.recovery;

import dev.rewind.catalog.Sql;
import dev.rewind.operation.Canonical;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/** SQL for previews, recovery records and the digests that bind them. Runs in the caller's transaction. */
@Component
@RequiresDatabase
class RecoveryRecords {

  record PreviewRow(UUID id, UUID organizationId, long incidentId, long positionId, long originalEventId, long flaggedEventId, long positionVersion,
      long streamSequence, String proposedTransactionId, int compensationQuantity, long beforeQuantity, long afterQuantity, String evidenceState,
      long evidenceThroughCountId, String evidenceDigest, String historyDigest, String planDigest, Instant createdAt, Instant expiresAt, boolean expired) {}

  record RecoveryRow(UUID id, long incidentId, UUID previewId, long flaggedEventId, long compensationEventId, long beforeQuantity, long afterQuantity,
      String evidenceState, boolean evidenceAcknowledged, String verificationJson, String actorKind, String actorId, UUID correlationId, Instant approvedAt) {}

  record EvidenceSnapshot(long throughCountId, String digest) {}

  private final JdbcClient jdbc;

  RecoveryRecords(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Looks a preview up by id in any organization, so a cross-organization reference can be told apart. */
  Optional<PreviewRow> preview(UUID id) {
    return jdbc.sql("""
            select *, expires_at <= clock_timestamp() as expired from recovery_preview where id = ?""")
        .param(id)
        .query((rs, n) -> new PreviewRow(rs.getObject("id", UUID.class), rs.getObject("organization_id", UUID.class), rs.getLong("incident_id"),
            rs.getLong("position_id"), rs.getLong("original_event_id"), rs.getLong("flagged_event_id"), rs.getLong("position_version"),
            rs.getLong("stream_sequence"), rs.getString("proposed_transaction_id"), rs.getInt("compensation_quantity"), rs.getLong("before_quantity"),
            rs.getLong("after_quantity"), rs.getString("evidence_state"), rs.getLong("evidence_through_count_id"), rs.getString("evidence_digest"),
            rs.getString("history_digest"), rs.getString("plan_digest"), Sql.instant(rs, "created_at"), Sql.instant(rs, "expires_at"), rs.getBoolean("expired")))
        .optional();
  }

  Optional<RecoveryRow> recoveryForIncident(OrganizationContext org, long incidentId) {
    return jdbc.sql("select *, verification::text as verification_text from recovery_record where organization_id = ? and incident_id = ?")
        .params(org.organizationId(), incidentId)
        .query((rs, n) -> new RecoveryRow(rs.getObject("id", UUID.class), rs.getLong("incident_id"), rs.getObject("preview_id", UUID.class),
            rs.getLong("flagged_event_id"), rs.getLong("compensation_event_id"), rs.getLong("before_quantity"), rs.getLong("after_quantity"),
            rs.getString("evidence_state"), rs.getBoolean("evidence_acknowledged"), rs.getString("verification_text"), rs.getString("actor_kind"),
            rs.getString("actor_id"), rs.getObject("correlation_id", UUID.class), Sql.instant(rs, "approved_at")))
        .optional();
  }

  /** Digest of every event of the position with sequence <= through (identity and content). */
  String historyDigest(OrganizationContext org, long positionId, long through) {
    List<Map<String, Object>> events = jdbc.sql("""
            select e.sequence, e.transaction_id, e.event_type, e.schema_version, e.quantity, e.document_ref, e.occurred_at, e.recorded_at,
                   e.reported_actor, e.counterparty, t.transaction_id as compensates
            from inventory_event e left join inventory_event t on t.organization_id = e.organization_id and t.id = e.compensates_event_id
            where e.organization_id = ? and e.position_id = ? and e.sequence <= ? order by e.sequence""")
        .params(org.organizationId(), positionId, through)
        .query((rs, n) -> {
          Map<String, Object> m = new LinkedHashMap<>();
          m.put("sequence", rs.getLong("sequence"));
          m.put("transactionId", rs.getString("transaction_id"));
          m.put("type", rs.getString("event_type"));
          m.put("schemaVersion", rs.getInt("schema_version"));
          m.put("quantity", rs.getInt("quantity"));
          m.put("documentRef", rs.getString("document_ref"));
          m.put("occurredAt", Sql.instant(rs, "occurred_at"));
          m.put("recordedAt", Sql.instant(rs, "recorded_at"));
          m.put("reportedActor", rs.getString("reported_actor"));
          m.put("counterparty", rs.getString("counterparty"));
          m.put("compensates", rs.getString("compensates"));
          return m;
        }).list();
    return Canonical.digest(events);
  }

  /** The counts of a zone (any scope) recorded so far: the newest id and a digest of them all. */
  EvidenceSnapshot evidence(OrganizationContext org, long zoneId) {
    long through = jdbc.sql("select coalesce(max(id), 0) from physical_count where organization_id = ? and zone_id = ?")
        .params(org.organizationId(), zoneId).query(Long.class).single();
    return new EvidenceSnapshot(through, evidenceDigest(org, zoneId, through));
  }

  String evidenceDigest(OrganizationContext org, long zoneId, long throughCountId) {
    List<Map<String, Object>> counts = jdbc.sql("""
            select c.id, c.count_ref, c.scope, pr.sku, c.counted_quantity, c.observed_at, c.recorded_at, c.source
            from physical_count c left join product pr on pr.organization_id = c.organization_id and pr.id = c.product_id
            where c.organization_id = ? and c.zone_id = ? and c.id <= ? order by c.id""")
        .params(org.organizationId(), zoneId, throughCountId)
        .query((rs, n) -> {
          Map<String, Object> m = new LinkedHashMap<>();
          m.put("id", rs.getLong("id"));
          m.put("countRef", rs.getString("count_ref"));
          m.put("scope", rs.getString("scope"));
          m.put("sku", rs.getString("sku"));
          m.put("counted", rs.getInt("counted_quantity"));
          m.put("observedAt", Sql.instant(rs, "observed_at"));
          m.put("recordedAt", Sql.instant(rs, "recorded_at"));
          m.put("source", rs.getString("source"));
          return m;
        }).list();
    return Canonical.digest(new ArrayList<>(counts));
  }
}
