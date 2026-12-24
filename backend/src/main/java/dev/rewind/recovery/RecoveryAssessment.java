package dev.rewind.recovery;

import dev.rewind.catalog.PositionRef;
import java.util.List;

/**
 * The authoritative eligibility of one incident, derived from persisted records only.
 * {@code planDigest} identifies the exact plan and the state it depends on; it is null unless
 * the incident is ELIGIBLE.
 */
public record RecoveryAssessment(String incidentRef, RecoveryEligibility eligibility, String reason, List<RecoveryCheck> checks, PositionRef position,
    String originalTransactionId, String flaggedTransactionId, Integer flaggedQuantity, long positionVersion, long streamSequence,
    String proposedTransactionId, Integer compensationQuantity, Long beforeQuantity, Long afterQuantity, List<String> preservedTransactionIds,
    Evidence evidence, String compensationTransactionId, String planDigest, List<String> limitations) {

  public boolean approvable() {
    return eligibility == RecoveryEligibility.ELIGIBLE;
  }
}
