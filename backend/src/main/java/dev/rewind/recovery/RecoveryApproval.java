package dev.rewind.recovery;

import dev.rewind.operation.IdempotencyKey;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Approval of a reviewed preview: the incident, the server-issued preview id and the plan digest
 * the approver saw. The digest is not trusted as proof; it must equal the digest the server
 * stored for that preview, and the server re-derives the plan before applying it.
 */
public record RecoveryApproval(String idempotencyKey, String incidentRef, UUID previewId, String reviewedPlanDigest, boolean acknowledgeMissingEvidence) {

  private static final Pattern DIGEST = Pattern.compile("^[0-9a-f]{64}$");

  public RecoveryApproval {
    IdempotencyKey.require(idempotencyKey);
    if (incidentRef == null || !incidentRef.matches("^INC-[A-Z0-9]{1,16}$")) throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "Invalid incident reference");
    if (previewId == null) throw new OperationRejectedException(RejectionReason.INVALID_PREVIEW, "A reviewed preview is required");
    if (reviewedPlanDigest == null || !DIGEST.matcher(reviewedPlanDigest).matches()) {
      throw new OperationRejectedException(RejectionReason.INVALID_PREVIEW, "The reviewed plan digest is missing or malformed");
    }
  }

  Map<String, Object> canonical() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("incident", incidentRef);
    m.put("previewId", previewId);
    m.put("reviewedPlanDigest", reviewedPlanDigest);
    m.put("acknowledgeMissingEvidence", acknowledgeMissingEvidence);
    return m;
  }
}
