package dev.rewind.monitoring;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.catalog.Sql;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.OperationRunner;
import dev.rewind.operation.RejectionReason;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/** One workspace's alerts. Every query starts from the trusted organization. */
@Service
@RequiresDatabase
public class AlertService {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  public record Alert(UUID id, String rule, String severity, String status, String resolution, Instant firstActivityAt, Instant lastActivityAt,
      Instant detectedAt, Instant resolvedAt, int occurrences, Map<String, Object> evidence) {}

  public record Page(List<Alert> items, long total) {}

  /** Open alerts by severity, and when the records were last checked (null before the first check). */
  public record Summary(int high, int medium, int low, Instant lastCheckedAt) {}

  private static final String COLUMNS = """
      select id, rule, severity, status, resolution, first_activity_at, last_activity_at, detected_at, resolved_at, occurrences,
             evidence::text as evidence
      from security_alert""";

  private final JdbcClient jdbc;
  private final OperationRunner runner;
  private final AuditLog audit;

  AlertService(JdbcClient jdbc, OperationRunner runner, AuditLog audit) {
    this.jdbc = jdbc;
    this.runner = runner;
    this.audit = audit;
  }

  /** Open alerts: most urgent first. Resolved ones: most recently resolved first. */
  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public Page list(OrganizationContext org, String status, long offset, int limit) {
    String order = "resolved".equals(status) ? "resolved_at desc, id"
        : "case severity when 'high' then 0 when 'medium' then 1 else 2 end, last_activity_at desc, id";
    List<Alert> items = jdbc.sql(COLUMNS + " where organization_id = :org and status = :status order by " + order + " limit :limit offset :offset")
        .param("org", org.organizationId()).param("status", status).param("limit", limit).param("offset", offset)
        .query((rs, n) -> read(rs)).list();
    long total = jdbc.sql("select count(*) from security_alert where organization_id = :org and status = :status")
        .param("org", org.organizationId()).param("status", status).query(Long.class).single();
    return new Page(items, total);
  }

  @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
  public Summary summary(OrganizationContext org) {
    Instant checked = jdbc.sql("select scanned_until from security_scan where scope = ?").param(org.organizationId().toString())
        .query((rs, n) -> Sql.instant(rs, "scanned_until")).optional().orElse(null);
    return jdbc.sql("""
            select count(*) filter (where severity = 'high') as high, count(*) filter (where severity = 'medium') as medium,
                   count(*) filter (where severity = 'low') as low
            from security_alert where organization_id = ? and status = 'open'""")
        .param(org.organizationId())
        .query((rs, n) -> new Summary(rs.getInt("high"), rs.getInt("medium"), rs.getInt("low"), checked)).single();
  }

  /** Closes an alert with what a person concluded. Repeating the same conclusion changes nothing. */
  public Alert resolve(OrganizationAccess access, UUID alertId, String resolution) {
    access.require(Permission.SECURITY_MANAGE);
    OperationContext ctx = OperationContext.of(access);
    return runner.run(ctx, Permission.SECURITY_MANAGE, "security.resolve_alert", null, alertId.toString(), () -> {
      Alert alert = jdbc.sql(COLUMNS + " where organization_id = :org and id = :id for update")
          .param("org", ctx.organizationId()).param("id", alertId).query((rs, n) -> read(rs)).optional()
          .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No such alert in this organization"));
      if ("resolved".equals(alert.status())) {
        if (resolution.equals(alert.resolution())) return alert;
        throw new OperationRejectedException(RejectionReason.PRECONDITION_FAILED, "The alert was already resolved");
      }
      jdbc.sql("""
              update security_alert set status = 'resolved', resolution = :resolution, resolved_by = :user, resolved_at = clock_timestamp()
              where id = :id""")
          .param("resolution", resolution).param("user", access.userId()).param("id", alertId).update();
      audit.append(ctx, AuditLog.Action.SECURITY_ALERT_RESOLVED, null, null, null, null,
          Map.of("alertId", alertId.toString(), "rule", alert.rule(), "resolution", resolution));
      return jdbc.sql(COLUMNS + " where id = :id").param("id", alertId).query((rs, n) -> read(rs)).single();
    });
  }

  @SuppressWarnings("unchecked")
  private static Alert read(ResultSet rs) throws SQLException {
    return new Alert(rs.getObject("id", UUID.class), rs.getString("rule"), rs.getString("severity"), rs.getString("status"), rs.getString("resolution"),
        Sql.instant(rs, "first_activity_at"), Sql.instant(rs, "last_activity_at"), Sql.instant(rs, "detected_at"), Sql.instant(rs, "resolved_at"),
        rs.getInt("occurrences"), JSON.readValue(rs.getString("evidence"), Map.class));
  }
}
