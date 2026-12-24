package dev.rewind.operation;

import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Audit records of successful sensitive operations. {@link #append} only runs inside the
 * operation's own transaction, so a record exists if and only if the operation committed.
 * The runtime login can insert and read audit records but cannot update, delete or truncate
 * them, and a trigger blocks the owner too. This is not cryptographic tamper evidence: a
 * database superuser can still alter them.
 */
@Component
@RequiresDatabase
public class AuditLog {

  public enum Action {
    FACT_RECORDED("inventory.fact_recorded"),
    MOVEMENT_EXECUTED("inventory.movement_executed"),
    RECOVERY_APPROVED("recovery.approved"),
    COMPENSATION_CREATED("recovery.compensation_created"),
    STARTER_DATASET_LOADED("workspace.starter_dataset_loaded"),
    SECURITY_ALERT_RESOLVED("security.alert_resolved"),
    SECURITY_EXPORT_CREATED("security.export_created");

    private final String dbValue;

    Action(String dbValue) {
      this.dbValue = dbValue;
    }

    public String dbValue() {
      return dbValue;
    }
  }

  public record Entry(long id, Instant recordedAt, String action, String outcome, String actorKind, String actorId, UUID correlationId,
      String idempotencyKey, Long eventId, UUID recoveryId, Long incidentId, String detailsJson) {}

  private final JdbcClient jdbc;

  public AuditLog(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Server-built details only (identifiers, quantities, versions); never client metadata. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void append(OperationContext ctx, Action action, String idempotencyKey, Long eventId, UUID recoveryId, Long incidentId, Map<String, ?> details) {
    jdbc.sql("""
            insert into audit_event (organization_id, action, outcome, actor_kind, actor_id, correlation_id, idempotency_key, event_id, recovery_id, incident_id, details)
            values (:org, :action, 'succeeded', :actorKind, :actorId, :correlation, :key, :event, :recovery, :incident, cast(:details as jsonb))""")
        .param("org", ctx.organizationId()).param("action", action.dbValue())
        .param("actorKind", ctx.actor().kind().dbValue()).param("actorId", ctx.actor().id())
        .param("correlation", ctx.correlationId()).param("key", idempotencyKey)
        .param("event", eventId, java.sql.Types.BIGINT).param("recovery", recoveryId, java.sql.Types.OTHER)
        .param("incident", incidentId, java.sql.Types.BIGINT).param("details", Canonical.json(details))
        .update();
  }

  @Transactional(readOnly = true)
  public List<Entry> entries(OrganizationContext org) {
    return jdbc.sql("""
            select id, recorded_at, action, outcome, actor_kind, actor_id, correlation_id, idempotency_key, event_id, recovery_id, incident_id, details::text as details
            from audit_event where organization_id = ? order by id""")
        .param(org.organizationId())
        .query((rs, n) -> new Entry(rs.getLong("id"), Sql.instant(rs, "recorded_at"), rs.getString("action"), rs.getString("outcome"),
            rs.getString("actor_kind"), rs.getString("actor_id"), rs.getObject("correlation_id", UUID.class), rs.getString("idempotency_key"),
            Sql.nullableLong(rs, "event_id"), rs.getObject("recovery_id", UUID.class), Sql.nullableLong(rs, "incident_id"), rs.getString("details")))
        .list();
  }
}
