package dev.rewind.operation;

/**
 * Why an operation did not take effect. {@code retryable} means the same request (same
 * idempotency key) may simply be sent again later; otherwise a person must decide what to do
 * (re-read, re-preview, fix the request). {@code httpStatus} and {@code publicCode} are what a
 * future endpoint may reveal; internal messages and SQL never leave the service.
 */
public enum RejectionReason {
  INVALID_REQUEST(false, 400, "invalid_request"),
  NOT_FOUND(false, 404, "not_found"),
  /** A referenced record exists, but in another organization. Reported to clients as not found. */
  CROSS_ORGANIZATION(false, 404, "not_found"),
  UNSUPPORTED(false, 422, "unsupported"),
  PRECONDITION_FAILED(false, 422, "precondition_failed"),
  INELIGIBLE(false, 422, "recovery_not_eligible"),
  INVALID_PREVIEW(false, 422, "invalid_preview"),
  STALE_PREVIEW(false, 409, "stale_preview"),
  EVIDENCE_NOT_ACKNOWLEDGED(false, 422, "evidence_not_acknowledged"),
  VERSION_CONFLICT(false, 409, "version_conflict"),
  IDEMPOTENCY_CONFLICT(false, 409, "idempotency_conflict"),
  ALREADY_RECOVERED(false, 409, "already_recovered"),
  /** The starter data only goes into a workspace with nothing in it. */
  WORKSPACE_NOT_EMPTY(false, 409, "workspace_not_empty"),
  /** The server holds as many starter workspaces as it is configured to. */
  STARTER_CAPACITY(false, 429, "starter_capacity_reached"),
  /** The workspace holds as many recorded entries as it is allowed. Corrections are still possible. */
  WORKSPACE_FULL(false, 409, "workspace_full"),
  /** Lock timeout, deadlock or serialization failure: nothing was committed; retry later. */
  DATABASE_CONTENTION(true, 503, "temporarily_unavailable"),
  /** The database failed; nothing was committed; retry later. */
  DATABASE_FAILURE(true, 503, "temporarily_unavailable"),
  /** A post-condition check failed and the transaction was rolled back. Needs investigation. */
  INTEGRITY_FAILURE(false, 500, "internal_error");

  private final boolean retryable;
  private final int httpStatus;
  private final String publicCode;

  RejectionReason(boolean retryable, int httpStatus, String publicCode) {
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    this.publicCode = publicCode;
  }

  public boolean retryable() {
    return retryable;
  }

  public int httpStatus() {
    return httpStatus;
  }

  public String publicCode() {
    return publicCode;
  }
}
