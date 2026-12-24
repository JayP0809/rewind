package dev.rewind.operation;

/**
 * Named points inside an operation's transaction. Production does nothing at them. Tests use
 * them to pause a transaction while it holds its locks (to prove another transaction really
 * waits) or to fail at an exact step (to prove the rollback is complete).
 */
@FunctionalInterface
public interface TransactionCheckpoints {

  enum Point {
    /** The organization's stream lock is held; nothing has been written yet. */
    STREAM_LOCKED,
    /** The event (or compensation) and its projection effect are written, nothing else yet. */
    EFFECT_APPENDED,
    /** Everything except the audit records is written. */
    BEFORE_AUDIT
  }

  void reached(Point point, OperationContext context, String operation);

  TransactionCheckpoints NONE = (point, context, operation) -> {};
}
