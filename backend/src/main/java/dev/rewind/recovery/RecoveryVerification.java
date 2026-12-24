package dev.rewind.recovery;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Verification of an applied recovery from persisted records. {@code physical} is kept apart:
 * a correct correction of the ledger is not a statement that the present stock was counted.
 */
public record RecoveryVerification(UUID recoveryId, String incidentRef, List<Check> checks, Physical physical) {

  public record Check(String code, boolean passed, String detail) {}

  public enum Reconciliation {
    /** No SKU-level count of the position exists; zone counts cannot be attributed to one SKU. */
    NOT_AVAILABLE,
    /** Compared at the latest SKU-level count's own time, read with later compensations. */
    AT_COUNT_TIME
  }

  /**
   * {@code remainingAtCount} is the count minus the corrected ledger at the count's time.
   * {@code eventsSinceCount} postings were recorded afterwards, so the present physical stock is
   * never claimed as verified.
   */
  public record Physical(Reconciliation reconciliation, String countRef, Instant observedAt, Long counted, Long correctedLedgerAtCount, Long remainingAtCount,
      long eventsSinceCount, String statement) {}

  public boolean allPassed() {
    return checks.stream().allMatch(Check::passed);
  }
}
