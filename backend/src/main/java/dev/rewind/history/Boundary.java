package dev.rewind.history;

import java.time.Instant;
import java.util.Objects;

/**
 * A point in recorded history. Every boundary resolves to a recorded sequence (the opening
 * state is per position), so "what was known then" never depends on when things occurred.
 */
public sealed interface Boundary {

  /** Each position at its opening balance, before any movement. */
  record Opening() implements Boundary {}

  /** After the event with this recorded sequence (0 is before anything was recorded). */
  record AtSequence(long sequence) implements Boundary {
    public AtSequence {
      if (sequence < 0) throw new InvalidBoundaryException("A sequence cannot be negative");
    }
  }

  /** Immediately before the event with this business transaction id was recorded. */
  record BeforeEvent(String transactionId) implements Boundary {
    public BeforeEvent {
      Objects.requireNonNull(transactionId, "transactionId");
    }
  }

  /** Immediately after the event with this business transaction id was recorded. */
  record AfterEvent(String transactionId) implements Boundary {
    public AfterEvent {
      Objects.requireNonNull(transactionId, "transactionId");
    }
  }

  /** Everything recorded at or before this instant (recorded time, not occurred time). */
  record AtRecordedTime(Instant recordedAt) implements Boundary {
    public AtRecordedTime {
      Objects.requireNonNull(recordedAt, "recordedAt");
    }
  }

  /** Everything recorded so far. */
  record Current() implements Boundary {}

  static Boundary opening() {
    return new Opening();
  }

  static Boundary atSequence(long sequence) {
    return new AtSequence(sequence);
  }

  static Boundary before(String transactionId) {
    return new BeforeEvent(transactionId);
  }

  static Boundary after(String transactionId) {
    return new AfterEvent(transactionId);
  }

  static Boundary recordedBy(Instant instant) {
    return new AtRecordedTime(instant);
  }

  static Boundary current() {
    return new Current();
  }
}
