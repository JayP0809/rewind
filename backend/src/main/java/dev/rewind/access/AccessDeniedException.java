package dev.rewind.access;

/** Access to an organization or operation was refused. The message is deliberately generic. */
public class AccessDeniedException extends RuntimeException {

  private final AccessDenial reason;

  public AccessDeniedException(AccessDenial reason) {
    super("Access denied");
    this.reason = reason;
  }

  /** Internal reason; never sent to a client. */
  public AccessDenial reason() {
    return reason;
  }
}
