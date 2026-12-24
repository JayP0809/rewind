package dev.rewind.api;

import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;

/** Bounds on times sent by a client, so an absurd one is a clear refusal rather than a database error. */
final class Times {

  private static final Instant EARLIEST = Instant.parse("1970-01-01T00:00:00Z");
  private static final Instant LATEST = Instant.parse("9999-12-31T23:59:59Z");
  private static final Instant EARLIEST_EVENT = Instant.parse("2000-01-01T00:00:00Z");

  private Times() {}

  /** For searching: any ordinary calendar time. */
  static void searchable(String name, Instant value) {
    if (value != null && (value.isBefore(EARLIEST) || value.isAfter(LATEST))) throw problem(name + " is not a usable time.");
  }

  /** For recording something that happened: not before 2000 and not more than a day ahead. */
  static void happened(String name, Instant value) {
    if (value.isBefore(EARLIEST_EVENT) || value.isAfter(Instant.now().plus(Duration.ofDays(1)))) {
      throw problem(name + " must be between the year 2000 and now.");
    }
  }

  private static OperationRejectedException problem(String text) {
    return new OperationRejectedException(RejectionReason.INVALID_REQUEST, text, Map.of("problem", text));
  }
}
