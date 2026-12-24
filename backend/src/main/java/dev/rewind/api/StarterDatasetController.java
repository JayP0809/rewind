package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.starter.StarterDatasetService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;

@ProtectedController
@Tag(name = "Starter data", description = "Optional fictional data for your own empty personal workspace.")
class StarterDatasetController {

  private final StarterDatasetService starter;

  StarterDatasetController(StarterDatasetService starter) {
    this.starter = starter;
  }

  @GetMapping("/starter-dataset")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Whether this workspace has the starter data")
  StarterDatasetService.Status status(OrganizationAccess access) {
    return starter.status(access);
  }

  @PostMapping("/starter-dataset")
  @RequiresPermission(Permission.WORKSPACE_SETUP)
  @Operation(summary = "Add the fictional Acme Logistics data to your own empty workspace",
      description = "201 when the data is added, 200 when it was already there. It cannot be removed, because history is never deleted.")
  ResponseEntity<StarterDatasetService.Status> load(OrganizationAccess access) {
    StarterDatasetService.Result result = starter.load(access);
    return ResponseEntity.status(result.created() ? HttpStatus.CREATED : HttpStatus.OK).body(result.status());
  }
}
