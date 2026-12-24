package dev.rewind.inventory;

import java.time.Instant;

/** The committed result of a movement command. {@code replayed} is true when it answers a retry. */
public record MovementOutcome(String transactionId, long sequence, long previousVersion, long positionVersion, long balanceBefore, long balanceAfter,
    Instant recordedAt, boolean replayed) {

  MovementOutcome asReplay() {
    return new MovementOutcome(transactionId, sequence, previousVersion, positionVersion, balanceBefore, balanceAfter, recordedAt, true);
  }
}
