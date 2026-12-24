package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Pattern;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;

@ProtectedController
@Tag(name = "Audit history", description = "Who did what, and what was refused. Recovery approvers and administrators only.")
class AuditController {

  private final ApiQueries queries;

  AuditController(ApiQueries queries) {
    this.queries = queries;
  }

  @GetMapping("/audit-events")
  @RequiresPermission(Permission.AUDIT_VIEW)
  @Operation(summary = "Completed changes, newest first")
  Paging.PageResponse<ApiQueries.AuditItem> audit(OrganizationAccess access,
      @RequestParam(required = false) @Pattern(regexp = "^[a-z_]+\\.[a-z_]+$") String action, @Valid @ParameterObject Paging paging) {
    var slice = queries.audit(access.organization(), action, paging.offset(), paging.size());
    return paging.response(slice.items(), slice.total());
  }

  @GetMapping("/operation-rejections")
  @RequiresPermission(Permission.AUDIT_VIEW)
  @Operation(summary = "Refused changes, newest first", description = "Recorded on a best-effort basis after the refused change was rolled back.")
  Paging.PageResponse<ApiQueries.RejectionItem> rejections(OrganizationAccess access,
      @RequestParam(required = false) @Pattern(regexp = "^[A-Z_]{3,40}$") String reason, @Valid @ParameterObject Paging paging) {
    var slice = queries.rejections(access.organization(), reason, paging.offset(), paging.size());
    return paging.response(slice.items(), slice.total());
  }
}
