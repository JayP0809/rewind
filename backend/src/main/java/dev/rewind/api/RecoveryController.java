package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.operation.OperationContext;
import dev.rewind.recovery.RecoveryApproval;
import dev.rewind.recovery.RecoveryAssessment;
import dev.rewind.recovery.RecoveryOutcome;
import dev.rewind.recovery.RecoveryPreview;
import dev.rewind.recovery.RecoveryPreviewService;
import dev.rewind.recovery.RecoveryService;
import dev.rewind.recovery.RecoveryVerification;
import dev.rewind.recovery.RecoveryVerifier;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.time.Instant;
import java.util.UUID;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;

@ProtectedController
@Tag(name = "Recovery", description = "Check, preview, approve and verify the correction of a duplicated entry. History is never deleted.")
class RecoveryController {

  /** The reviewed preview being approved. */
  record ApprovalRequest(@NotNull UUID previewId, @NotNull @Pattern(regexp = Formats.DIGEST) String planDigest, Boolean acknowledgeMissingEvidence) {}

  /** A committed correction. Who approved it is in the audit trail, which needs more access. */
  record RecoveryView(UUID recoveryId, String incidentRef, String compensationTransactionId, long beforeQuantity, long afterQuantity, String evidenceState,
      Instant approvedAt) {}

  private final RecoveryService recovery;
  private final RecoveryPreviewService previews;
  private final RecoveryVerifier verifier;

  RecoveryController(RecoveryService recovery, RecoveryPreviewService previews, RecoveryVerifier verifier) {
    this.recovery = recovery;
    this.previews = previews;
    this.verifier = verifier;
  }

  @GetMapping("/incidents/{incidentRef}/recovery-assessment")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Whether this incident can be corrected, and why. Changes nothing.")
  RecoveryAssessment assessment(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.INCIDENT) String incidentRef) {
    return recovery.assess(access.organization(), incidentRef);
  }

  @PostMapping("/incidents/{incidentRef}/recovery-previews")
  @RequiresPermission(Permission.RECOVERY_PREVIEW)
  @Operation(summary = "Create a preview to review before approving",
      description = "201 with a previewId when the incident is eligible; 200 with the reasons when it is not. The ledger is not changed. A preview expires after 15 minutes.")
  ResponseEntity<RecoveryPreview> preview(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.INCIDENT) String incidentRef) {
    RecoveryPreview preview = previews.preview(OperationContext.of(access), incidentRef);
    return ResponseEntity.status(preview.previewId() == null ? HttpStatus.OK : HttpStatus.CREATED).body(preview);
  }

  @PostMapping("/incidents/{incidentRef}/recovery-approvals")
  @RequiresPermission(Permission.RECOVERY_APPROVE)
  @Operation(summary = "Approve the reviewed preview and write the correction",
      description = "Refused if anything relevant changed since the preview. 201 the first time, 200 when repeated with the same key.")
  ResponseEntity<RecoveryOutcome> approve(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.INCIDENT) String incidentRef,
      @Parameter(required = true, description = IdempotencyHeader.HELP) @RequestHeader(name = IdempotencyHeader.NAME, required = false) String key,
      @Valid @RequestBody ApprovalRequest body) {
    RecoveryOutcome outcome = recovery.approve(OperationContext.of(access), new RecoveryApproval(IdempotencyHeader.require(key), incidentRef, body.previewId(),
        body.planDigest(), Boolean.TRUE.equals(body.acknowledgeMissingEvidence())));
    return ResponseEntity.status(outcome.replayed() ? HttpStatus.OK : HttpStatus.CREATED).body(outcome);
  }

  @GetMapping("/incidents/{incidentRef}/recovery-verification")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Check a committed correction against the ledger")
  RecoveryVerification verification(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.INCIDENT) String incidentRef) {
    return verifier.verify(access.organization(), incidentRef);
  }

  @GetMapping("/recoveries")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Committed corrections, oldest first")
  Paging.PageResponse<RecoveryView> recoveries(OrganizationAccess access, @Valid @ParameterObject Paging paging) {
    return paging.of(recovery.history(access.organization()).stream()
        .map(r -> new RecoveryView(r.recoveryId(), r.incidentRef(), r.compensationTransactionId(), r.beforeQuantity(), r.afterQuantity(), r.evidenceState(),
            r.approvedAt()))
        .toList());
  }
}
