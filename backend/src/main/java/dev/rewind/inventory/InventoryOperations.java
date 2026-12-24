package dev.rewind.inventory;

import static dev.rewind.operation.TransactionCheckpoints.Point.BEFORE_AUDIT;
import static dev.rewind.operation.TransactionCheckpoints.Point.EFFECT_APPENDED;
import static dev.rewind.operation.TransactionCheckpoints.Point.STREAM_LOCKED;

import dev.rewind.access.Permission;
import dev.rewind.catalog.CatalogService;
import dev.rewind.ledger.InventoryEventStore;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.ledger.PositionHistory;
import dev.rewind.ledger.RecordedEvent;
import dev.rewind.ledger.StreamLock;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.Canonical;
import dev.rewind.operation.IdempotencyStore;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.OperationRunner;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.WorkspaceQuota;
import dev.rewind.operation.TransactionCheckpoints;
import dev.rewind.platform.config.RequiresDatabase;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.stereotype.Service;

/**
 * Idempotent, audited inventory writes. Each call is one transaction: stream lock, idempotency
 * lookup, preconditions, event and projection, idempotency record, audit record.
 *
 * <p>The trusted import path ({@link InventoryEventStore#importHistory}, used by development
 * seeding) stays separate: it loads history that was recorded elsewhere and is not audited.
 */
@Service
@RequiresDatabase
public class InventoryOperations {

  public static final String RECORD_FACT = "inventory.record_fact";
  public static final String EXECUTE_MOVEMENT = "inventory.execute_movement";

  private final OperationRunner runner;
  private final WorkspaceQuota quota;
  private final StreamLock streamLock;
  private final IdempotencyStore idempotency;
  private final InventoryEventStore store;
  private final CatalogService catalog;
  private final PositionHistory history;
  private final AuditLog audit;
  private final TransactionCheckpoints checkpoints;

  public InventoryOperations(OperationRunner runner, StreamLock streamLock, IdempotencyStore idempotency, InventoryEventStore store, CatalogService catalog,
      PositionHistory history, AuditLog audit, TransactionCheckpoints checkpoints, WorkspaceQuota quota) {
    this.quota = quota;
    this.runner = runner;
    this.streamLock = streamLock;
    this.idempotency = idempotency;
    this.store = store;
    this.catalog = catalog;
    this.history = history;
    this.audit = audit;
    this.checkpoints = checkpoints;
  }

  public FactOutcome recordFact(OperationContext ctx, RecordFact request) {
    String key = request.idempotencyKey();
    String fingerprint = Canonical.fingerprint(RECORD_FACT, withActor(ctx, request.canonical()));
    NewInventoryEvent event = request.event();
    return runner.run(ctx, Permission.INVENTORY_OPERATE, RECORD_FACT, key, event.transactionId(), () -> {
      streamLock.lock(ctx.organization());
      checkpoints.reached(STREAM_LOCKED, ctx, RECORD_FACT);
      var stored = idempotency.find(ctx, RECORD_FACT, key);
      if (stored.isPresent()) return idempotency.replay(stored.get(), fingerprint, FactOutcome.class, key).asReplay();
      quota.requireRoom(ctx.organization());

      RecordedEvent recorded = store.append(ctx.organization(), event);
      checkpoints.reached(EFFECT_APPENDED, ctx, RECORD_FACT);
      Long balance = history.current(ctx.organization(), recorded.positionId()).balance();
      FactOutcome outcome = new FactOutcome(recorded.transactionId(), recorded.sequence(), recorded.sequence(), balance, recorded.recordedAt(), false);
      idempotency.save(ctx, RECORD_FACT, key, fingerprint, outcome, recorded.id(), null);
      checkpoints.reached(BEFORE_AUDIT, ctx, RECORD_FACT);
      Map<String, Object> details = new LinkedHashMap<>(request.canonical());
      details.put("sequence", recorded.sequence());
      details.put("balanceAfter", balance);
      audit.append(ctx, AuditLog.Action.FACT_RECORDED, key, recorded.id(), null, null, details);
      return outcome;
    });
  }

  public MovementOutcome executeMovement(OperationContext ctx, MovementCommand command) {
    String key = command.idempotencyKey();
    String fingerprint = Canonical.fingerprint(EXECUTE_MOVEMENT, withActor(ctx, command.canonical()));
    return runner.run(ctx, Permission.INVENTORY_OPERATE, EXECUTE_MOVEMENT, key, command.transactionId(), () -> {
      streamLock.lock(ctx.organization());
      checkpoints.reached(STREAM_LOCKED, ctx, EXECUTE_MOVEMENT);
      var stored = idempotency.find(ctx, EXECUTE_MOVEMENT, key);
      if (stored.isPresent()) return idempotency.replay(stored.get(), fingerprint, MovementOutcome.class, key).asReplay();
      quota.requireRoom(ctx.organization());

      long positionId = catalog.positionId(ctx.organization(), command.position())
          .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No inventory position " + command.position() + " in this organization"));
      PositionHistory.State state = history.current(ctx.organization(), positionId);
      if (state.version() != command.expectedPositionVersion()) {
        throw new OperationRejectedException(RejectionReason.VERSION_CONFLICT,
            "Position " + command.position() + " is at version " + state.version() + ", not " + command.expectedPositionVersion(),
            Map.of("expectedVersion", command.expectedPositionVersion(), "currentVersion", state.version(), "position", command.position().toString()));
      }
      if (state.balance() == null) {
        throw new OperationRejectedException(RejectionReason.PRECONDITION_FAILED, "No opening balance is recorded for " + command.position(),
            Map.of("position", command.position().toString()));
      }
      long before = state.balance();
      long after = before + command.quantity();
      if (after < 0) {
        throw new OperationRejectedException(RejectionReason.PRECONDITION_FAILED, "The command would make " + command.position() + " negative",
            Map.of("balance", before, "quantity", command.quantity()));
      }
      NewInventoryEvent event = new NewInventoryEvent(command.transactionId(), command.type(), command.position(), command.quantity(), command.documentRef(),
          history.serverTime(), ctx.actor().toString(), command.counterparty(), null);
      RecordedEvent recorded = store.append(ctx.organization(), event);
      checkpoints.reached(EFFECT_APPENDED, ctx, EXECUTE_MOVEMENT);
      MovementOutcome outcome = new MovementOutcome(recorded.transactionId(), recorded.sequence(), state.version(), recorded.sequence(), before, after,
          recorded.recordedAt(), false);
      idempotency.save(ctx, EXECUTE_MOVEMENT, key, fingerprint, outcome, recorded.id(), null);
      checkpoints.reached(BEFORE_AUDIT, ctx, EXECUTE_MOVEMENT);
      Map<String, Object> details = new LinkedHashMap<>(command.canonical());
      details.put("sequence", recorded.sequence());
      details.put("previousVersion", state.version());
      details.put("balanceBefore", before);
      details.put("balanceAfter", after);
      audit.append(ctx, AuditLog.Action.MOVEMENT_EXECUTED, key, recorded.id(), null, null, details);
      return outcome;
    });
  }

  /** The actor is part of the request identity: another actor cannot replay someone else's result. */
  static Map<String, Object> withActor(OperationContext ctx, Map<String, Object> fields) {
    Map<String, Object> m = new LinkedHashMap<>(fields);
    m.put("actor", ctx.actor().toString());
    return m;
  }
}
