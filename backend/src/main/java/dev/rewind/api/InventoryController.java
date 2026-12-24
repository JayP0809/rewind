package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.catalog.PositionRef;
import dev.rewind.history.CorrectedBalance;
import dev.rewind.history.HistoricalState;
import dev.rewind.history.InventoryReconstruction;
import dev.rewind.ledger.PositionBalance;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;

@ProtectedController
@Tag(name = "Inventory and history", description = "Current stock, stock at an earlier point, and physical counts. Read only.")
class InventoryController {

  record HistoryLine(String facility, String zone, String sku, Long openingQuantity, long netChange, Long quantity, long version) {
    static HistoryLine of(PositionBalance p) {
      return new HistoryLine(p.position().facility(), p.position().zone(), p.position().sku(), p.openingQuantity(), p.netChange(), p.quantity(),
          p.lastSequence());
    }
  }

  /** {@code total} is null when any position in scope is unknown. */
  record HistoryView(Long sequence, long currentSequence, Long total, long unknownPositions, boolean fullReplay, long eventsReplayed,
      Paging.PageResponse<HistoryLine> positions) {}

  private final ApiQueries queries;
  private final InventoryReconstruction history;

  InventoryController(ApiQueries queries, InventoryReconstruction history) {
    this.queries = queries;
    this.history = history;
  }

  @GetMapping("/inventory")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Current recorded stock of each product in each area",
      description = "A quantity of null means unknown: no opening balance is recorded. Use `version` as expectedPositionVersion when recording a movement.")
  Paging.PageResponse<ApiQueries.InventoryItem> inventory(OrganizationAccess access, @Valid @ParameterObject ScopeFilter filter,
      @Valid @ParameterObject Paging paging) {
    var slice = queries.inventory(access.organization(), filter.scope(), paging.offset(), paging.size());
    return paging.response(slice.items(), slice.total());
  }

  @GetMapping("/inventory/history")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Recorded stock as it was at an earlier point",
      description = "Rebuilt from the recorded events. Positions with no event by that point are not listed.")
  HistoryView history(OrganizationAccess access, @Valid @ParameterObject BoundaryFilter at, @Valid @ParameterObject ScopeFilter filter,
      @Valid @ParameterObject Paging paging) {
    HistoricalState state = history.reconstruct(access.organization(), at.boundary(), filter.scope());
    return new HistoryView(state.sequence(), state.currentSequence(), state.total(), state.unknownPositions(), state.source().fullReplay(),
        state.source().eventsAfterSnapshot(), paging.of(state.positions().stream().map(HistoryLine::of).toList()));
  }

  @GetMapping("/inventory/retrospective")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "An earlier recorded figure beside the same figure read with later corrections")
  CorrectedBalance retrospective(OrganizationAccess access,
      @RequestParam @NotNull @Pattern(regexp = Formats.FACILITY) String facility,
      @RequestParam @NotNull @Pattern(regexp = Formats.ZONE) String zone,
      @RequestParam @NotNull @Pattern(regexp = Formats.SKU) @Size(max = 32) String sku,
      @Valid @ParameterObject BoundaryFilter at) {
    return history.corrected(access.organization(), at.boundary(), new PositionRef(facility, zone, sku));
  }

  @GetMapping("/physical-counts")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Physical counts, newest first", description = "What people counted on the shelves. Counts never change recorded stock.")
  Paging.PageResponse<ApiQueries.Count> counts(OrganizationAccess access, @Valid @ParameterObject ScopeFilter filter, @Valid @ParameterObject Paging paging) {
    var slice = queries.counts(access.organization(), filter.scope(), paging.offset(), paging.size());
    return paging.response(slice.items(), slice.total());
  }
}
