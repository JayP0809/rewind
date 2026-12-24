package dev.rewind.recovery;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/** The committed result of an approved recovery. {@code replayed} is true when it answers a retry. */
public record RecoveryOutcome(UUID recoveryId, String incidentRef, UUID previewId, String compensationTransactionId, long compensationSequence,
    long beforeQuantity, long afterQuantity, String evidenceState, boolean evidenceAcknowledged, Map<String, Boolean> verification, Instant approvedAt,
    boolean replayed) {

  RecoveryOutcome asReplay() {
    return new RecoveryOutcome(recoveryId, incidentRef, previewId, compensationTransactionId, compensationSequence, beforeQuantity, afterQuantity,
        evidenceState, evidenceAcknowledged, verification, approvedAt, true);
  }
}
