package dev.rewind.recovery;

/**
 * Eligibility of an incident for the supported recovery (same vocabulary as the browser demo:
 * eligible, review, blocked, invalid, applied).
 */
public enum RecoveryEligibility {
  /** Every check passes and no SKU-level count contradicts the duplicate. Approvable. */
  ELIGIBLE,
  /** The checks pass, but a SKU-level count contradicts the duplicate. Not approvable here. */
  NEEDS_REVIEW,
  /** At least one check failed or could not be evaluated. Not approvable. */
  NOT_ELIGIBLE,
  /** The incident's original or flagged event is missing. */
  RECORDS_MISSING,
  /** A compensation of the flagged event already exists. */
  ALREADY_RECOVERED
}
