package dev.rewind.operation;

import dev.rewind.access.AccessDeniedException;
import dev.rewind.access.MembershipGuard;
import dev.rewind.access.Permission;
import dev.rewind.ledger.LedgerRejectedException;
import dev.rewind.platform.config.RequiresDatabase;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Runs one state-changing operation as the root of exactly one database transaction
 * (READ COMMITTED; the operation takes its organization's stream lock first). Everything the
 * operation writes, including its idempotency and audit records, commits together or not at all.
 *
 * <p>An operation may not run inside a caller's transaction: it would then commit with the
 * caller, and a rejection record written afterwards could be rolled back with it. After a
 * rollback, the rejection (or database failure) is recorded in a separate transaction.
 *
 * <p>A signed-in person's membership is confirmed again after the work and before the commit (see
 * {@link MembershipGuard}).
 *
 * <p>Retries: none for business rejections. One bounded re-run happens only when the
 * idempotency key's unique constraint fires, which means a concurrent request with the same key
 * committed first; the re-run then finds its result. Deadlocks, lock timeouts and serialization
 * failures are reported as retryable {@link RejectionReason#DATABASE_CONTENTION}, never retried
 * here, so no loop is unbounded.
 */
@Component
@RequiresDatabase
public class OperationRunner {

  private final TransactionTemplate tx;
  private final RejectionRecorder rejections;

  private final MembershipGuard guard;

  public OperationRunner(PlatformTransactionManager transactions, RejectionRecorder rejections, MembershipGuard guard) {
    this.guard = guard;
    this.tx = new TransactionTemplate(transactions);
    this.tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    this.tx.setTimeout(30);
    this.rejections = rejections;
  }

  public <T> T run(OperationContext ctx, Permission permission, String operation, String idempotencyKey, String subject, Supplier<T> work) {
    if (TransactionSynchronizationManager.isActualTransactionActive()) {
      throw new IllegalStateException(operation + " must be the root of its own transaction");
    }
    Supplier<T> guarded = () -> {
      T result = work.get();
      if (ctx.actor().kind() == TrustedActor.Kind.AUTHENTICATED) guard.confirm(ctx.organizationId(), UUID.fromString(ctx.actor().id()), permission);
      return result;
    };
    try {
      try {
        return tx.execute(status -> guarded.get());
      } catch (DuplicateKeyException e) {
        if (!String.valueOf(e.getMostSpecificCause().getMessage()).contains("idempotency_record_key_unique")) throw e;
        return tx.execute(status -> guarded.get());
      }
    } catch (AccessDeniedException e) {
      throw e; // not an operation failure: reported and recorded as a refused access
    } catch (OperationRejectedException e) {
      rejections.record(ctx, operation, e, idempotencyKey, subject);
      throw e;
    } catch (RuntimeException e) {
      OperationRejectedException mapped = classify(e);
      rejections.record(ctx, operation, mapped, idempotencyKey, subject);
      throw mapped;
    }
  }

  /** PostgreSQL states that mean "wait or retry": lock timeout, deadlock, serialization failure, cancelled statement. */
  private static final java.util.Set<String> CONTENTION_STATES = java.util.Set.of("55P03", "40P01", "40001", "57014");

  /** Turns an unexpected failure inside a write into a typed, safe refusal. */
  public static OperationRejectedException classify(RuntimeException e) {
    for (Throwable t = e; t != null; t = t.getCause()) {
      if (t instanceof java.sql.SQLException sql && CONTENTION_STATES.contains(sql.getSQLState())) {
        return new OperationRejectedException(RejectionReason.DATABASE_CONTENTION, "Database contention; nothing was committed",
            Map.of("sqlState", sql.getSQLState()), e);
      }
    }
    return switch (e) {
      case LedgerRejectedException l -> switch (l.reason()) {
        case ALREADY_COMPENSATED -> new OperationRejectedException(RejectionReason.ALREADY_RECOVERED, l.getMessage(), Map.of("ledgerReason", l.reason().name()), l);
        case UNKNOWN_POSITION, UNKNOWN_COMPENSATION_TARGET -> new OperationRejectedException(RejectionReason.NOT_FOUND, l.getMessage(), Map.of("ledgerReason", l.reason().name()), l);
        default -> new OperationRejectedException(RejectionReason.INVALID_REQUEST, l.getMessage(), Map.of("ledgerReason", l.reason().name()), l);
      };
      case ConcurrencyFailureException c -> new OperationRejectedException(RejectionReason.DATABASE_CONTENTION, "Database contention; nothing was committed", Map.of(), c);
      case org.springframework.dao.DataIntegrityViolationException d when String.valueOf(d.getMostSpecificCause().getMessage()).contains("recovery_record_one_per") ->
          new OperationRejectedException(RejectionReason.ALREADY_RECOVERED, "The incident was already recovered", Map.of(), d);
      case QueryTimeoutException q -> new OperationRejectedException(RejectionReason.DATABASE_CONTENTION, "Database timeout; nothing was committed", Map.of(), q);
      case DataAccessException d -> new OperationRejectedException(RejectionReason.DATABASE_FAILURE, "Database failure; nothing was committed", Map.of(), d);
      case TransactionException t -> new OperationRejectedException(RejectionReason.DATABASE_FAILURE, "Transaction failure; nothing was committed", Map.of(), t);
      case IllegalArgumentException i -> new OperationRejectedException(RejectionReason.INVALID_REQUEST, i.getMessage(), Map.of(), i);
      default -> new OperationRejectedException(RejectionReason.INTEGRITY_FAILURE, "Unexpected failure; nothing was committed", Map.of(), e);
    };
  }
}
