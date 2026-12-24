package dev.rewind.api;

import dev.rewind.catalog.InventoryScope;
import io.swagger.v3.oas.annotations.Parameter;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/** Optional narrowing by facility, area and product. */
record ScopeFilter(
    @Parameter(description = "Facility code, for example rtm") @Pattern(regexp = Formats.FACILITY) String facility,
    @Parameter(description = "Area code, for example STO-B") @Pattern(regexp = Formats.ZONE) String zone,
    @Parameter(description = "Product SKU, for example SKU-20193") @Pattern(regexp = Formats.SKU) @Size(max = 32) String sku) {

  InventoryScope scope() {
    return new InventoryScope(facility, zone, sku);
  }
}
