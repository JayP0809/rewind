package dev.rewind.monitoring;

import dev.rewind.access.MembershipGuard;
import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.OperationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * A copy of one workspace's alerts, audit history or security events, as CSV or JSON. The export is
 * itself written to the audit history, in the same transaction.
 */
@Service
@RequiresDatabase
public class SecurityExportService {

  /** The newest rows of each kind an export can hold. */
  static final int MAX_ROWS = 5_000;
  private static final JsonMapper JSON = JsonMapper.builder().build();

  public record Export(String filename, String contentType, int rows, boolean truncated, String content) {}

  private static final Map<String, String> QUERIES = Map.of(
      "alerts", """
          select id, rule, severity, status, resolution, first_activity_at, last_activity_at, detected_at, resolved_at, resolved_by, occurrences,
                 evidence::text as evidence
          from security_alert where organization_id = :org order by detected_at desc, id limit :limit""",
      "audit", """
          select a.id, a.recorded_at, a.action, a.actor_kind, a.actor_id, e.transaction_id, i.incident_ref, a.recovery_id, a.details::text as details
          from audit_event a
          left join inventory_event e on e.organization_id = a.organization_id and e.id = a.event_id
          left join incident i on i.organization_id = a.organization_id and i.id = a.incident_id
          where a.organization_id = :org order by a.id desc limit :limit""",
      // Someone who is not part of the workspace appears only as a short reference.
      "events", """
          select s.first_seen_at, s.last_seen_at, s.category, s.reason, s.permission, s.occurrences, left(s.subject_hash, 8) as account_ref,
                 (select m.user_id from organization_membership m where m.organization_id = s.organization_id and m.user_id = s.user_id) as member_id
          from security_event s where s.organization_id = :org order by s.last_seen_at desc, s.id desc limit :limit""");

  private final JdbcClient jdbc;
  private final AuditLog audit;
  private final MembershipGuard guard;
  private final TransactionTemplate tx;

  SecurityExportService(JdbcClient jdbc, AuditLog audit, MembershipGuard guard, PlatformTransactionManager transactions) {
    this.jdbc = jdbc;
    this.audit = audit;
    this.guard = guard;
    this.tx = new TransactionTemplate(transactions);
    this.tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    this.tx.setTimeout(30);
  }

  public Export export(OrganizationAccess access, String kind, String format) {
    access.require(Permission.AUDIT_VIEW);
    String query = QUERIES.get(kind);
    if (query == null || !("csv".equals(format) || "json".equals(format))) throw new IllegalArgumentException("Unsupported export");
    OperationContext ctx = OperationContext.of(access);
    return tx.execute(status -> {
      List<Map<String, Object>> rows = jdbc.sql(query).param("org", access.organization().organizationId()).param("limit", MAX_ROWS + 1)
          .query((rs, n) -> {
            var meta = rs.getMetaData();
            Map<String, Object> row = new LinkedHashMap<>();
            for (int i = 1; i <= meta.getColumnCount(); i++) {
              Object value = rs.getObject(i);
              if (value instanceof Timestamp t) value = t.toInstant().toString();
              else if (value != null && !(value instanceof Number)) value = value.toString();
              row.put(meta.getColumnLabel(i), value);
            }
            return row;
          }).list();
      boolean truncated = rows.size() > MAX_ROWS;
      List<Map<String, Object>> kept = truncated ? rows.subList(0, MAX_ROWS) : rows;
      audit.append(ctx, AuditLog.Action.SECURITY_EXPORT_CREATED, null, null, null, null,
          Map.of("kind", kind, "format", format, "rows", kept.size()));
      guard.confirm(access.organization().organizationId(), access.userId(), Permission.AUDIT_VIEW);
      String filename = "rewind-" + kind + "-" + LocalDate.now(ZoneOffset.UTC) + "." + format;
      return "csv".equals(format)
          ? new Export(filename, "text/csv", kept.size(), truncated, csv(kept))
          : new Export(filename, "application/json", kept.size(), truncated, JSON.writeValueAsString(kept));
    });
  }

  static String csv(List<Map<String, Object>> rows) {
    if (rows.isEmpty()) return "";
    List<String> lines = new ArrayList<>();
    lines.add(String.join(",", rows.getFirst().keySet()));
    for (Map<String, Object> row : rows) lines.add(row.values().stream().map(SecurityExportService::cell).collect(Collectors.joining(",")));
    return String.join("\r\n", lines) + "\r\n";
  }

  /** Quoted, and text that a spreadsheet would run as a formula is made plain text first. Numbers stay numbers. */
  static String cell(Object value) {
    if (value == null) return "";
    if (value instanceof Number) return value.toString();
    String text = value.toString();
    if (!text.isEmpty() && "=+-@\t\r".indexOf(text.charAt(0)) >= 0) text = "'" + text;
    return "\"" + text.replace("\"", "\"\"") + "\"";
  }
}
