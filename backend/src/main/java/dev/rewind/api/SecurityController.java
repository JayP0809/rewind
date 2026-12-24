package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.monitoring.AlertService;
import dev.rewind.monitoring.SecurityExportService;
import dev.rewind.monitoring.SecurityScanner;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.util.UUID;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;

@ProtectedController
@Tag(name = "Security", description = "Alerts found by fixed rules over this workspace's own records, and copies of them. Approvers and administrators only.")
class SecurityController {

  record Resolution(@NotNull @Pattern(regexp = "^(expected|handled|false_alarm)$") String resolution) {}

  record ExportRequest(@NotNull @Pattern(regexp = "^(alerts|audit|events)$") String kind, @NotNull @Pattern(regexp = "^(csv|json)$") String format) {}

  private final AlertService alerts;
  private final SecurityScanner scanner;
  private final SecurityExportService exports;

  SecurityController(AlertService alerts, SecurityScanner scanner, SecurityExportService exports) {
    this.alerts = alerts;
    this.scanner = scanner;
    this.exports = exports;
  }

  @GetMapping("/security/summary")
  @RequiresPermission(Permission.AUDIT_VIEW)
  @Operation(summary = "Open alerts by severity")
  AlertService.Summary summary(OrganizationAccess access) {
    return alerts.summary(access.organization());
  }

  @GetMapping("/security/alerts")
  @RequiresPermission(Permission.AUDIT_VIEW)
  @Operation(summary = "Alerts with their evidence", description = "Open alerts come most urgent first. An alert is a finding by a rule, not proof of intent.")
  Paging.PageResponse<AlertService.Alert> list(OrganizationAccess access,
      @RequestParam(defaultValue = "open") @Pattern(regexp = "^(open|resolved)$") String status, @Valid @ParameterObject Paging paging) {
    var page = alerts.list(access.organization(), status, paging.offset(), paging.size());
    return paging.response(page.items(), page.total());
  }

  @PostMapping("/security/scan")
  @RequiresPermission(Permission.AUDIT_VIEW)
  @Operation(summary = "Check the records against the rules now", description = "The same check also runs in the background. It changes no stock record.")
  AlertService.Summary scan(OrganizationAccess access) {
    scanner.scan(access.organization().organizationId());
    return alerts.summary(access.organization());
  }

  @PostMapping("/security/alerts/{alertId}/resolution")
  @RequiresPermission(Permission.SECURITY_MANAGE)
  @Operation(summary = "Close an alert", description = "expected, handled or false_alarm. Written to the audit history. Administrators only.")
  AlertService.Alert resolve(OrganizationAccess access, @PathVariable UUID alertId, @Valid @RequestBody Resolution body) {
    return alerts.resolve(access, alertId, body.resolution());
  }

  @PostMapping("/security/exports")
  @RequiresPermission(Permission.AUDIT_VIEW)
  @Operation(summary = "Copy alerts, audit history or security events", description = "At most the newest 5,000 rows. Written to the audit history.")
  SecurityExportService.Export export(OrganizationAccess access, @Valid @RequestBody ExportRequest body) {
    return exports.export(access, body.kind(), body.format());
  }
}
