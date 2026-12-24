package dev.rewind.ledger;

import java.time.Instant;
import java.util.Objects;

/**
 * An event that was already recorded at a known time by an earlier system (development data,
 * a future history import). The store still assigns the sequence and still refuses a recorded
 * time earlier than the latest one, so imported history cannot reorder what is known.
 */
public record HistoricalEvent(NewInventoryEvent event, Instant recordedAt) {
  public HistoricalEvent {
    Objects.requireNonNull(event, "event");
    Objects.requireNonNull(recordedAt, "recordedAt");
    recordedAt = recordedAt.truncatedTo(java.time.temporal.ChronoUnit.MICROS);
  }
}
