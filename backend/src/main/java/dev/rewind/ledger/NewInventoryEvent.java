package dev.rewind.ledger;

import dev.rewind.catalog.PositionRef;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * A validated operational event to append. The recorded time and sequence are not part of it:
 * the event store assigns them. Metadata is limited to typed, bounded fields; there is no
 * free-form payload.
 */
public record NewInventoryEvent(
    String transactionId,
    EventType type,
    PositionRef position,
    int quantity,
    String documentRef,
    Instant occurredAt,
    String reportedActor,
    String counterparty,
    String compensatesTransactionId) {

  public static final int SCHEMA_VERSION = 1;
  public static final int MAX_ABS_QUANTITY = 1_000_000;
  static final Pattern BUSINESS_ID = Pattern.compile("^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$");

  public NewInventoryEvent {
    businessId(transactionId, "transactionId");
    Objects.requireNonNull(type, "type");
    Objects.requireNonNull(position, "position");
    Objects.requireNonNull(occurredAt, "occurredAt");
    occurredAt = occurredAt.truncatedTo(ChronoUnit.MICROS);
    if (Math.abs((long) quantity) > MAX_ABS_QUANTITY) throw new IllegalArgumentException("quantity is outside +/-" + MAX_ABS_QUANTITY);
    if (!type.accepts(quantity)) throw new IllegalArgumentException(type + " does not accept quantity " + quantity);
    if (type != EventType.OPENING_BALANCE) businessId(documentRef, "documentRef");
    else if (documentRef != null) businessId(documentRef, "documentRef");
    if ((type == EventType.COMPENSATION) != (compensatesTransactionId != null)) {
      throw new IllegalArgumentException("compensatesTransactionId is required for, and only for, a compensation");
    }
    if (compensatesTransactionId != null) businessId(compensatesTransactionId, "compensatesTransactionId");
    text(reportedActor, "reportedActor", 120);
    text(counterparty, "counterparty", 160);
  }

  public static NewInventoryEvent opening(String transactionId, PositionRef position, int quantity, Instant occurredAt) {
    return new NewInventoryEvent(transactionId, EventType.OPENING_BALANCE, position, quantity, null, occurredAt, null, null, null);
  }

  public static NewInventoryEvent movement(String transactionId, EventType type, PositionRef position, int quantity, String documentRef, Instant occurredAt, String reportedActor) {
    return new NewInventoryEvent(transactionId, type, position, quantity, documentRef, occurredAt, reportedActor, null, null);
  }

  public static NewInventoryEvent compensation(String transactionId, String compensates, PositionRef position, int quantity, String documentRef, Instant occurredAt, String reportedActor) {
    return new NewInventoryEvent(transactionId, EventType.COMPENSATION, position, quantity, documentRef, occurredAt, reportedActor, null, compensates);
  }

  static void businessId(String value, String field) {
    Objects.requireNonNull(value, field);
    if (value.length() > 64 || !BUSINESS_ID.matcher(value).matches()) throw new IllegalArgumentException(field + " has an invalid format");
  }

  static void text(String value, String field, int max) {
    if (value != null && (value.isEmpty() || value.length() > max)) throw new IllegalArgumentException(field + " must be 1 to " + max + " characters");
  }
}
