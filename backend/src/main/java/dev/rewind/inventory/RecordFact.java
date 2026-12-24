package dev.rewind.inventory;

import dev.rewind.ledger.EventType;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.operation.IdempotencyKey;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

/**
 * Recording an externally observed business event: a fact that already happened elsewhere, such
 * as a sale reported by a store system. It is recorded as reported, even when it is an
 * operational error (a duplicate, a sale beyond recorded stock): Rewind's job is to show such
 * errors, not to lose them. Only the ledger's integrity rules apply (signs, unique business id,
 * opening first, recorded order). Compensations are not facts; only recovery creates them.
 */
public record RecordFact(String idempotencyKey, NewInventoryEvent event) {

  public RecordFact {
    IdempotencyKey.require(idempotencyKey);
    Objects.requireNonNull(event, "event");
    if (event.type() == EventType.COMPENSATION) {
      throw new OperationRejectedException(RejectionReason.UNSUPPORTED, "Compensations are created only by an approved recovery");
    }
  }

  Map<String, Object> canonical() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("transactionId", event.transactionId());
    m.put("type", event.type().dbValue());
    m.put("facility", event.position().facility());
    m.put("zone", event.position().zone());
    m.put("sku", event.position().sku());
    m.put("quantity", event.quantity());
    m.put("documentRef", event.documentRef());
    m.put("occurredAt", event.occurredAt());
    m.put("reportedActor", event.reportedActor());
    m.put("counterparty", event.counterparty());
    return m;
  }
}
