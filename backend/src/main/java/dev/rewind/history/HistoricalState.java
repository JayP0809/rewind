package dev.rewind.history;

import dev.rewind.catalog.PositionRef;
import dev.rewind.ledger.PositionBalance;
import java.util.List;
import java.util.Optional;

/**
 * Recorded inventory at a boundary. Lists every position in scope with recorded history at the
 * boundary. A position without an opening balance has an unknown quantity, never zero, and then
 * the scope total is unknown too.
 *
 * @param sequence the resolved recorded sequence, or null for the per-position opening state
 * @param currentSequence the organization's latest sequence when this was computed
 */
public record HistoricalState(Boundary boundary, Long sequence, long currentSequence, List<PositionBalance> positions, ReplaySource source) {

  public HistoricalState {
    positions = List.copyOf(positions);
  }

  /** Sum of quantities, or null when any listed position is unknown. */
  public Long total() {
    long sum = 0;
    for (PositionBalance p : positions) {
      if (!p.known()) return null;
      sum += p.quantity();
    }
    return sum;
  }

  public long unknownPositions() {
    return positions.stream().filter(p -> !p.known()).count();
  }

  public Optional<PositionBalance> position(PositionRef ref) {
    return positions.stream().filter(p -> p.position().equals(ref)).findFirst();
  }

  /**
   * How the state was computed.
   *
   * @param snapshotId the snapshot used as a starting point, or null for a full replay
   * @param rejectedSnapshots snapshots that were considered and refused, with the reason
   */
  public record ReplaySource(Long snapshotId, Long snapshotSequence, long eventsAfterSnapshot, List<String> rejectedSnapshots) {
    public ReplaySource {
      rejectedSnapshots = List.copyOf(rejectedSnapshots);
    }

    public boolean fullReplay() {
      return snapshotId == null;
    }
  }
}
