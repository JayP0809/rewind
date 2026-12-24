package dev.rewind.inventory;

import dev.rewind.catalog.PositionRef;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.operation.IdempotencyKey;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * Executing a new business command inside Rewind: move stock on one position now. Unlike a
 * recorded fact, a command must satisfy its preconditions when it runs: the position's opening
 * balance is known, the result is not negative, and the position is still at
 * {@code expectedPositionVersion}, the version the caller read before deciding (optimistic
 * concurrency). Supported: receipt, sale and adjustment of one position. Transfers touch two
 * positions and are not supported as commands yet.
 */
public record MovementCommand(String idempotencyKey, String transactionId, EventType type, PositionRef position, int quantity, String documentRef,
    String counterparty, long expectedPositionVersion) {

  static final Set<EventType> SUPPORTED = Set.of(EventType.RECEIPT, EventType.SALE, EventType.ADJUSTMENT);

  public MovementCommand {
    IdempotencyKey.require(idempotencyKey);
    if (type == null || !SUPPORTED.contains(type)) {
      throw new OperationRejectedException(RejectionReason.UNSUPPORTED, "Supported commands: receipt, sale, adjustment");
    }
    if (expectedPositionVersion < 0) throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "expectedPositionVersion cannot be negative");
    try {
      // Same validation as every event (identifiers, signs, bounds); the time is assigned later.
      NewInventoryEvent.movement(transactionId, type, position, quantity, documentRef, java.time.Instant.EPOCH, "validation");
    } catch (IllegalArgumentException | NullPointerException e) {
      throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, String.valueOf(e.getMessage()));
    }
    if (counterparty != null && (counterparty.isBlank() || counterparty.length() > 160)) {
      throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "counterparty must be 1 to 160 characters");
    }
  }

  Map<String, Object> canonical() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("transactionId", transactionId);
    m.put("type", type.dbValue());
    m.put("facility", position.facility());
    m.put("zone", position.zone());
    m.put("sku", position.sku());
    m.put("quantity", quantity);
    m.put("documentRef", documentRef);
    m.put("counterparty", counterparty);
    m.put("expectedPositionVersion", expectedPositionVersion);
    return m;
  }
}
