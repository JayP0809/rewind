package dev.rewind.operation;

import java.util.Map;
import java.util.TreeMap;

/**
 * A typed refusal. Thrown inside the operation's transaction, it rolls everything back. The
 * message is for logs and tests; clients only ever see {@link RejectionReason#publicCode()}.
 * {@code details} hold safe, structured facts (versions, identifiers), never SQL or secrets.
 */
public class OperationRejectedException extends RuntimeException {

  private final RejectionReason reason;
  private final Map<String, Object> details;

  public OperationRejectedException(RejectionReason reason, String message) {
    this(reason, message, Map.of(), null);
  }

  public OperationRejectedException(RejectionReason reason, String message, Map<String, ?> details) {
    this(reason, message, details, null);
  }

  public OperationRejectedException(RejectionReason reason, String message, Map<String, ?> details, Throwable cause) {
    super(message, cause);
    this.reason = reason;
    this.details = java.util.Collections.unmodifiableMap(new TreeMap<>(details));
  }

  public RejectionReason reason() {
    return reason;
  }

  public Map<String, Object> details() {
    return details;
  }

  public boolean retryable() {
    return reason.retryable();
  }
}
