package dev.rewind.recovery;

import dev.rewind.catalog.Sql;
import dev.rewind.operation.OperationContext;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Creates reviewed recovery previews. Previewing never changes the ledger, the projection or
 * any incident; the only row it writes is the preview itself, so that approval can be bound to
 * exactly what was reviewed. It reads one consistent snapshot (REPEATABLE READ) and takes no
 * stream lock, so it never blocks writers.
 *
 * <p>Lifecycle: issued for an ELIGIBLE incident; valid until {@code rewind.recovery.preview-ttl}
 * (default 15 minutes) passes, the incident is recovered, or anything the plan depends on
 * changes (any event of the position, any count of its zone). Expired or used previews are kept,
 * never deleted, as part of the record of what was reviewed.
 */
@Service
@RequiresDatabase
public class RecoveryPreviewService {

  private final JdbcClient jdbc;
  private final RecoveryAssessor assessor;
  private final Duration ttl;

  public RecoveryPreviewService(JdbcClient jdbc, RecoveryAssessor assessor, @Value("${rewind.recovery.preview-ttl:PT15M}") Duration ttl) {
    if (ttl.isNegative() || ttl.isZero() || ttl.compareTo(Duration.ofHours(24)) > 0) throw new IllegalArgumentException("rewind.recovery.preview-ttl must be within 24 hours");
    this.jdbc = jdbc;
    this.assessor = assessor;
    this.ttl = ttl;
  }

  @Transactional(isolation = Isolation.REPEATABLE_READ)
  public RecoveryPreview preview(OperationContext ctx, String incidentRef) {
    return preview(ctx, incidentRef, ttl);
  }

  @Transactional(isolation = Isolation.REPEATABLE_READ)
  RecoveryPreview preview(OperationContext ctx, String incidentRef, Duration lifetime) {
    RecoveryAssessor.Assessed a = assessor.assess(ctx.organization(), incidentRef);
    RecoveryAssessment view = a.view();
    if (!view.approvable()) return new RecoveryPreview(null, null, null, null, view);
    record Issued(UUID id, Instant createdAt, Instant expiresAt) {}
    Issued issued = jdbc.sql("""
            insert into recovery_preview (organization_id, incident_id, position_id, original_event_id, flagged_event_id, position_version, stream_sequence,
                                          proposed_transaction_id, compensation_quantity, before_quantity, after_quantity, evidence_state,
                                          evidence_through_count_id, evidence_digest, history_digest, plan_digest, expires_at, actor_kind, actor_id, correlation_id)
            values (:org, :incident, :position, :original, :flagged, :version, :stream, :proposed, :quantity, :before, :after, :evidence,
                    :through, :evidenceDigest, :historyDigest, :planDigest, clock_timestamp() + make_interval(secs => :seconds), :actorKind, :actorId, :correlation)
            returning id, created_at, expires_at""")
        .param("org", ctx.organizationId()).param("incident", a.incident().id()).param("position", a.incident().positionId())
        .param("original", a.original().id()).param("flagged", a.flagged().id()).param("version", view.positionVersion())
        .param("stream", view.streamSequence()).param("proposed", view.proposedTransactionId()).param("quantity", view.compensationQuantity())
        .param("before", view.beforeQuantity()).param("after", view.afterQuantity()).param("evidence", view.evidence().dbValue())
        .param("through", a.evidence().throughCountId()).param("evidenceDigest", a.evidence().digest()).param("historyDigest", a.historyDigest())
        .param("planDigest", view.planDigest()).param("seconds", lifetime.toNanos() / 1e9)
        .param("actorKind", ctx.actor().kind().dbValue()).param("actorId", ctx.actor().id()).param("correlation", ctx.correlationId())
        .query((rs, n) -> new Issued(rs.getObject("id", UUID.class), Sql.instant(rs, "created_at"), Sql.instant(rs, "expires_at"))).single();
    return new RecoveryPreview(issued.id(), view.planDigest(), issued.createdAt(), issued.expiresAt(), view);
  }
}
