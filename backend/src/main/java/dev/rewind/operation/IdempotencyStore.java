package dev.rewind.operation;

import dev.rewind.platform.config.RequiresDatabase;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * Committed results of idempotent operations, keyed by (organization, operation, key).
 *
 * <p>Lifecycle: an operation, holding its organization's stream lock, looks the key up. Found
 * with the same request fingerprint: the stored result is returned and nothing is executed
 * again. Found with a different fingerprint: {@link RejectionReason#IDEMPOTENCY_CONFLICT}. Not
 * found: the operation runs and saves its result in the same transaction, so a rolled-back
 * attempt leaves no record and may be retried. The unique constraint is the final guard.
 * Records are kept indefinitely (no cleanup job), so a retry is answered however late it comes;
 * a retention policy must keep that promise for at least the documented retry window.
 */
@Component
@RequiresDatabase
public class IdempotencyStore {

  public record Stored(String fingerprint, String resultJson, Long eventId, UUID recoveryId) {}

  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final JdbcClient jdbc;

  public IdempotencyStore(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  @Transactional(propagation = Propagation.MANDATORY)
  public Optional<Stored> find(OperationContext ctx, String operation, String key) {
    return jdbc.sql("""
            select request_fingerprint, result::text as result, event_id, recovery_id from idempotency_record
            where organization_id = ? and operation = ? and idempotency_key = ?""")
        .params(ctx.organizationId(), operation, key)
        .query((rs, n) -> new Stored(rs.getString("request_fingerprint"), rs.getString("result"),
            rs.getObject("event_id") == null ? null : rs.getLong("event_id"), rs.getObject("recovery_id", UUID.class)))
        .optional();
  }

  /** The stored result if the request matches; a conflict if the key was used for another request. */
  public <T> T replay(Stored stored, String fingerprint, Class<T> type, String key) {
    if (!stored.fingerprint().equals(fingerprint)) {
      throw new OperationRejectedException(RejectionReason.IDEMPOTENCY_CONFLICT,
          "Idempotency key " + key + " was already used for a different request", Map.of("idempotencyKey", key));
    }
    return JSON.readValue(stored.resultJson(), type);
  }

  @Transactional(propagation = Propagation.MANDATORY)
  public void save(OperationContext ctx, String operation, String key, String fingerprint, Object result, Long eventId, UUID recoveryId) {
    jdbc.sql("""
            insert into idempotency_record (organization_id, operation, idempotency_key, request_fingerprint, result, event_id, recovery_id, correlation_id)
            values (:org, :operation, :key, :fingerprint, cast(:result as jsonb), :event, :recovery, :correlation)""")
        .param("org", ctx.organizationId()).param("operation", operation).param("key", key).param("fingerprint", fingerprint)
        .param("result", JSON.writeValueAsString(result)).param("event", eventId, java.sql.Types.BIGINT)
        .param("recovery", recoveryId, java.sql.Types.OTHER).param("correlation", ctx.correlationId())
        .update();
  }
}
