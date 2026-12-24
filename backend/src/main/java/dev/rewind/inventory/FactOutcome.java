package dev.rewind.inventory;

import java.time.Instant;

/** The committed result of recording a fact. {@code replayed} is true when it answers a retry. */
public record FactOutcome(String transactionId, long sequence, long positionVersion, Long balanceAfter, Instant recordedAt, boolean replayed) {

  FactOutcome asReplay() {
    return new FactOutcome(transactionId, sequence, positionVersion, balanceAfter, recordedAt, true);
  }
}
