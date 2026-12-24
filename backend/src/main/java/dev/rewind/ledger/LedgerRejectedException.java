package dev.rewind.ledger;

/** The event store refused an append. Nothing from the failed transaction is persisted. */
public class LedgerRejectedException extends RuntimeException {

  public enum Reason {
    UNKNOWN_POSITION,
    UNKNOWN_COMPENSATION_TARGET,
    DUPLICATE_TRANSACTION_ID,
    OPENING_NOT_FIRST,
    DUPLICATE_OPENING,
    COMPENSATION_INVALID,
    ALREADY_COMPENSATED,
    RECORDED_OUT_OF_ORDER,
    OCCURRED_AFTER_RECORDED,
    INTEGRITY
  }

  private final Reason reason;

  public LedgerRejectedException(Reason reason, String message, Throwable cause) {
    super(message, cause);
    this.reason = reason;
  }

  public LedgerRejectedException(Reason reason, String message) {
    this(reason, message, null);
  }

  public Reason reason() {
    return reason;
  }
}
