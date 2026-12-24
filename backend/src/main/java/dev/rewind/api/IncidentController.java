package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.incident.IncidentRecord;
import dev.rewind.incident.IncidentService;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.recovery.DuplicatePostingDetector;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Pattern;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;

@ProtectedController
@Tag(name = "Incidents", description = "Recorded mistakes and likely duplicates. Read only.")
class IncidentController {

  record DuplicateCandidate(String originalTransactionId, String duplicateTransactionId, String facility, String zone, String sku, boolean corrected) {}

  private final ApiQueries queries;
  private final IncidentService incidents;
  private final DuplicatePostingDetector detector;

  IncidentController(ApiQueries queries, IncidentService incidents, DuplicatePostingDetector detector) {
    this.queries = queries;
    this.incidents = incidents;
    this.detector = detector;
  }

  @GetMapping("/incidents")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Incidents, newest first")
  Paging.PageResponse<IncidentRecord> list(OrganizationAccess access, @RequestParam(required = false) @Pattern(regexp = "^(open|compensated)$") String status,
      @Valid @ParameterObject Paging paging) {
    var slice = queries.incidentRefs(access.organization(), status == null ? null : "compensated".equals(status), paging.offset(), paging.size());
    return paging.response(slice.items().stream().map(ref -> incidents.find(access.organization(), ref).orElseThrow()).toList(), slice.total());
  }

  @GetMapping("/incidents/{incidentRef}")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "One incident")
  IncidentRecord incident(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.INCIDENT) String incidentRef) {
    return incidents.find(access.organization(), incidentRef)
        .orElseThrow(() -> new OperationRejectedException(RejectionReason.NOT_FOUND, "No such incident in this organization"));
  }

  @GetMapping("/duplicate-candidates")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Pairs of entries that look like the same change recorded twice",
      description = "A fixed rule: same position, document and quantity within five minutes. A candidate is not a confirmed incident.")
  Paging.PageResponse<DuplicateCandidate> duplicates(OrganizationAccess access, @Valid @ParameterObject Paging paging) {
    return paging.of(detector.pairs(access.organization()).stream()
        .map(p -> new DuplicateCandidate(p.originalTransactionId(), p.duplicateTransactionId(), p.position().facility(), p.position().zone(),
            p.position().sku(), p.compensated()))
        .toList());
  }
}
