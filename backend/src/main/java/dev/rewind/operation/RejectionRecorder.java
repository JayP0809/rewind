package dev.rewind.operation;

import dev.rewind.catalog.Sql;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Evidence of operations that did not take effect: rejections, conflicts and database failures.
 * Called only after the business transaction has rolled back, in its own short transaction, so
 * it can never keep part of a business change and never says anything succeeded. If writing the
 * record fails, the failure is logged and the original rejection is still reported.
 *
 * <p>This is the raw material for the later conflict and security monitoring (repeated stale
 * approvals, idempotency key misuse, cross-organization references). Each record is permanent;
 * over the API, how fast one person can cause them is bounded by the write rate limits.
 */
@Component
@RequiresDatabase
public class RejectionRecorder {

  private static final Logger log = LoggerFactory.getLogger("rewind.operations.rejections");

  public record Rejection(long id, Instant recordedAt, String operation, String reason, boolean retryable, String actorKind, String actorId,
      UUID correlationId, String idempotencyKey, String subject, String detailsJson) {}

  private final JdbcClient jdbc;
  private final TransactionTemplate tx;

  private final MeterRegistry metrics;

  public RejectionRecorder(JdbcClient jdbc, PlatformTransactionManager transactions, MeterRegistry metrics) {
    this.metrics = metrics;
    this.jdbc = jdbc;
    this.tx = new TransactionTemplate(transactions);
  }

  public void record(OperationContext ctx, String operation, OperationRejectedException rejection, String idempotencyKey, String subject) {
    // Structured and free of SQL text and secrets; identifiers only.
    log.warn("operation rejected operation={} reason={} retryable={} organization={} actor={} correlation={} subject={}", operation,
        rejection.reason(), rejection.retryable(), ctx.organizationId(), ctx.actor(), ctx.correlationId(), subject);
    metrics.counter("rewind.operations.rejected", "reason", rejection.reason().name()).increment();
    Map<String, Object> details = new TreeMap<>(rejection.details());
    try {
      tx.executeWithoutResult(status -> jdbc.sql("""
              insert into operation_rejection (organization_id, operation, reason, retryable, actor_kind, actor_id, correlation_id, idempotency_key, subject, details)
              values (:org, :operation, :reason, :retryable, :actorKind, :actorId, :correlation, :key, :subject, cast(:details as jsonb))""")
          .param("org", ctx.organizationId()).param("operation", operation).param("reason", rejection.reason().name())
          .param("retryable", rejection.retryable()).param("actorKind", ctx.actor().kind().dbValue()).param("actorId", ctx.actor().id())
          .param("correlation", ctx.correlationId())
          .param("key", idempotencyKey != null && idempotencyKey.length() <= 128 ? idempotencyKey : null)
          .param("subject", subject != null && subject.length() <= 120 ? subject : null)
          .param("details", Canonical.json(details))
          .update());
    } catch (RuntimeException e) {
      log.error("could not record a rejection operation={} reason={} correlation={} failure={}", operation, rejection.reason(), ctx.correlationId(),
          e.getClass().getSimpleName());
    }
  }

  @Transactional(readOnly = true)
  public List<Rejection> rejections(OrganizationContext org) {
    return jdbc.sql("""
            select id, recorded_at, operation, reason, retryable, actor_kind, actor_id, correlation_id, idempotency_key, subject, details::text as details
            from operation_rejection where organization_id = ? order by id""")
        .param(org.organizationId())
        .query((rs, n) -> new Rejection(rs.getLong("id"), Sql.instant(rs, "recorded_at"), rs.getString("operation"), rs.getString("reason"),
            rs.getBoolean("retryable"), rs.getString("actor_kind"), rs.getString("actor_id"), rs.getObject("correlation_id", UUID.class),
            rs.getString("idempotency_key"), rs.getString("subject"), rs.getString("details")))
        .list();
  }
}
