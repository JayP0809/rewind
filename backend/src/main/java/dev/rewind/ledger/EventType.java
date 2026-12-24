package dev.rewind.ledger;

/**
 * Supported operational event types (schema version 1) and the sign each quantity must have.
 * Mirrors the database constraint inventory_event_effect_sign; both are enforced.
 */
public enum EventType {
  /** The known quantity of a position when its history starts. Zero is a known quantity. */
  OPENING_BALANCE,
  RECEIPT,
  SALE,
  ADJUSTMENT,
  TRANSFER_OUT,
  TRANSFER_IN,
  /** Exactly neutralizes one earlier movement of the same position. */
  COMPENSATION;

  public String dbValue() {
    return name().toLowerCase();
  }

  public static EventType fromDb(String value) {
    return valueOf(value.toUpperCase());
  }

  public boolean accepts(int quantity) {
    return switch (this) {
      case OPENING_BALANCE -> quantity >= 0;
      case RECEIPT, TRANSFER_IN -> quantity > 0;
      case SALE, TRANSFER_OUT -> quantity < 0;
      case ADJUSTMENT, COMPENSATION -> quantity != 0;
    };
  }
}
