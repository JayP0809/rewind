package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;

@ProtectedController
@Tag(name = "Facilities and products", description = "What the workspace stocks and where. Read only.")
class CatalogController {

  private final ApiQueries queries;

  CatalogController(ApiQueries queries) {
    this.queries = queries;
  }

  @GetMapping("/facilities")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "List facilities and their areas")
  List<ApiQueries.Facility> facilities(OrganizationAccess access) {
    return queries.facilities(access.organization(), null);
  }

  @GetMapping("/facilities/{facilityCode}")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "One facility and its areas")
  ApiQueries.Facility facility(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.FACILITY) String facilityCode) {
    return queries.facilities(access.organization(), facilityCode).stream().findFirst().orElseThrow(CatalogController::missing);
  }

  @GetMapping("/products")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "List products, optionally matching a name or SKU")
  Paging.PageResponse<ApiQueries.Product> products(OrganizationAccess access, @RequestParam(required = false) @Size(max = 64) @Pattern(regexp = Formats.PLAIN_TEXT) String search,
      @Valid @ParameterObject Paging paging) {
    var slice = queries.products(access.organization(), null, search, paging.offset(), paging.size());
    return paging.response(slice.items(), slice.total());
  }

  @GetMapping("/products/{sku}")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "One product")
  ApiQueries.Product product(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.SKU) @Size(max = 32) String sku) {
    return queries.products(access.organization(), sku, null, 0, 1).items().stream().findFirst().orElseThrow(CatalogController::missing);
  }

  private static OperationRejectedException missing() {
    return new OperationRejectedException(RejectionReason.NOT_FOUND, "Not found in this organization");
  }
}
