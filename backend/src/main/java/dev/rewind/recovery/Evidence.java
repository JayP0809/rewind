package dev.rewind.recovery;

import java.time.Instant;
import java.util.List;

/**
 * Physical evidence for a duplicate posting.
 *
 * <p>Policy: only a SKU-level count of the incident's position, observed after the flagged
 * event, can corroborate or contradict it. It corroborates when the count differs from the
 * ledger as recorded at the count by exactly the duplicated quantity (or by zero if the
 * duplicate was already compensated by then), and contradicts otherwise. Whole-zone counts
 * cover every SKU in the zone, so they are listed as context and never decide. Missing evidence
 * does not block recovery, but approval must acknowledge it explicitly; contradicting evidence
 * blocks approval (NEEDS_REVIEW).
 */
public record Evidence(State state, String detail, String skuCountRef, Instant skuCountObservedAt, Long variance, Long expectedVariance,
    List<ZoneCount> zoneCountsAfterFlagged) {

  public enum State { CORROBORATES, CONTRADICTS, MISSING }

  /** A whole-zone count after the flagged event, with the zone's recorded total at that time (null if any position is unknown). */
  public record ZoneCount(String countRef, Instant observedAt, long counted, Long zoneLedgerTotal, Long variance) {}

  String dbValue() {
    return state.name().toLowerCase(java.util.Locale.ROOT);
  }
}
