package dev.rewind.incident;

import dev.rewind.catalog.PositionRef;
import java.time.Instant;
import java.util.List;

/**
 * A persisted incident. {@code status} and {@code compensatedBy} are derived from the event
 * store when read (whether the flagged event has a compensation), not stored.
 */
public record IncidentRecord(String incidentRef, String kind, String title, PositionRef position, String originalTransactionId, String flaggedTransactionId,
    Instant detectedAt, String detectedBy, Instant recordedAt, List<String> evidenceCountRefs, Status status, String compensatedBy) {

  public enum Status { OPEN, COMPENSATED }
}
