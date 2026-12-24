package dev.rewind.api;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.catalog.PositionRef;
import dev.rewind.history.EventBalance;
import dev.rewind.history.InventoryReconstruction;
import dev.rewind.inventory.FactOutcome;
import dev.rewind.inventory.InventoryOperations;
import dev.rewind.inventory.MovementCommand;
import dev.rewind.inventory.MovementOutcome;
import dev.rewind.inventory.RecordFact;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.InventoryEventStore;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.ledger.RecordedEvent;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springdoc.core.annotations.ParameterObject;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;

@ProtectedController
@Tag(name = "Transactions", description = "The append-only record of stock changes, and the two ways to add to it.")
class TransactionController {

  record TransactionView(String transactionId, long sequence, String type, String facility, String zone, String sku, int quantity, String documentRef,
      Instant occurredAt, Instant recordedAt, String reportedActor, String counterparty, String compensates) {
    static TransactionView of(RecordedEvent e) {
      return new TransactionView(e.transactionId(), e.sequence(), e.type().dbValue(), e.position().facility(), e.position().zone(), e.position().sku(),
          e.quantity(), e.documentRef(), e.occurredAt(), e.recordedAt(), e.reportedActor(), e.counterparty(), e.compensatesTransactionId());
    }
  }

  /** {@code throughSequence} pins the list: pass it back to page through the same history. */
  record TransactionPage(List<TransactionView> items, int page, int size, long totalItems, int totalPages, long throughSequence) {}

  record TransactionDetail(TransactionView transaction, Long balanceBefore, Long balanceAfter) {}

  record TransactionFilter(
      @Parameter(description = "Event type") @Pattern(regexp = "^(opening_balance|receipt|sale|adjustment|transfer_out|transfer_in|compensation)$") String type,
      @Parameter(description = "Source document reference") @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String documentRef,
      @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) Instant occurredFrom,
      @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) Instant occurredTo,
      @Parameter(description = "Only events up to this sequence; default is the latest") @Min(0) Long throughSequence,
      @Parameter(description = "newest (default) or oldest first") @Pattern(regexp = "^(newest|oldest)$") String order) {}

  /** What a person or system asks to happen now. The server assigns the time and records who asked. */
  record MovementRequest(
      @NotNull @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String transactionId,
      @NotNull @Pattern(regexp = "^(receipt|sale|adjustment)$") String type,
      @NotNull @Pattern(regexp = Formats.FACILITY) String facility,
      @NotNull @Pattern(regexp = Formats.ZONE) String zone,
      @NotNull @Pattern(regexp = Formats.SKU) @Size(max = 32) String sku,
      @Schema(description = "Positive adds stock, negative removes it") @NotNull @Min(-1_000_000) @Max(1_000_000) Integer quantity,
      @NotNull @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String documentRef,
      @Size(min = 1, max = 160) @Pattern(regexp = Formats.PLAIN_TEXT) String counterparty,
      @Schema(description = "The position's `version` when you read it") @NotNull @Min(0) Long expectedPositionVersion) {}

  /** What a source system says already happened. It is recorded as reported, even if it is wrong. */
  record FactRequest(
      @NotNull @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String transactionId,
      @NotNull @Pattern(regexp = "^(opening_balance|receipt|sale|adjustment|transfer_out|transfer_in)$") String type,
      @NotNull @Pattern(regexp = Formats.FACILITY) String facility,
      @NotNull @Pattern(regexp = Formats.ZONE) String zone,
      @NotNull @Pattern(regexp = Formats.SKU) @Size(max = 32) String sku,
      @NotNull @Min(-1_000_000) @Max(1_000_000) Integer quantity,
      @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String documentRef,
      @NotNull Instant occurredAt,
      @Schema(description = "Who the source system says did it. Not the signed-in person, who is recorded separately.") @Size(min = 1, max = 120) @Pattern(regexp = Formats.PLAIN_TEXT) String reportedActor,
      @Size(min = 1, max = 160) @Pattern(regexp = Formats.PLAIN_TEXT) String counterparty) {}

  private final InventoryEventStore store;
  private final InventoryReconstruction history;
  private final InventoryOperations operations;

  TransactionController(InventoryEventStore store, InventoryReconstruction history, InventoryOperations operations) {
    this.store = store;
    this.history = history;
    this.operations = operations;
  }

  @GetMapping("/transactions")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "Search recorded stock changes")
  TransactionPage transactions(OrganizationAccess access, @Valid @ParameterObject ScopeFilter scope, @Valid @ParameterObject TransactionFilter filter,
      @Valid @ParameterObject Paging paging) {
    Times.searchable("occurredFrom", filter.occurredFrom());
    Times.searchable("occurredTo", filter.occurredTo());
    long current = store.currentSequence(access.organization());
    long through = filter.throughSequence() == null ? current : Math.min(filter.throughSequence(), current);
    var query = new InventoryEventStore.EventFilter(scope.facility(), scope.zone(), scope.sku(), filter.type() == null ? null : EventType.fromDb(filter.type()),
        filter.documentRef(), filter.occurredFrom(), filter.occurredTo(), through, !"oldest".equals(filter.order()));
    var page = paging.response(store.page(access.organization(), query, paging.offset(), paging.size()).stream().map(TransactionView::of).toList(),
        store.count(access.organization(), query));
    return new TransactionPage(page.items(), page.page(), page.size(), page.totalItems(), page.totalPages(), through);
  }

  @GetMapping("/transactions/{transactionId}")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  @Operation(summary = "One stock change, with the recorded stock just before and after it")
  TransactionDetail transaction(OrganizationAccess access, @PathVariable @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String transactionId) {
    if (store.find(access.organization(), transactionId).isEmpty()) {
      throw new OperationRejectedException(RejectionReason.NOT_FOUND, "No such transaction in this organization");
    }
    EventBalance around = history.around(access.organization(), transactionId);
    return new TransactionDetail(TransactionView.of(around.event()), around.before(), around.after());
  }

  @PostMapping("/movements")
  @RequiresPermission(Permission.INVENTORY_OPERATE)
  @Operation(summary = "Record a movement now",
      description = "Refused if the stock changed since you read it, is unknown, or would become negative. 201 the first time, 200 when repeated with the same key.")
  ResponseEntity<MovementOutcome> movement(OrganizationAccess access,
      @Parameter(required = true, description = IdempotencyHeader.HELP) @RequestHeader(name = IdempotencyHeader.NAME, required = false) String key,
      @Valid @RequestBody MovementRequest body) {
    EventType type = EventType.fromDb(body.type());
    requireSign(type, body.quantity());
    MovementOutcome outcome = operations.executeMovement(OperationContext.of(access),
        new MovementCommand(IdempotencyHeader.require(key), body.transactionId(), type, new PositionRef(body.facility(), body.zone(), body.sku()),
            body.quantity(), body.documentRef(), body.counterparty(), body.expectedPositionVersion()));
    return created(access, outcome.transactionId(), outcome.replayed(), outcome);
  }

  @PostMapping("/facts")
  @RequiresPermission(Permission.INVENTORY_OPERATE)
  @Operation(summary = "Record what a source system reports already happened",
      description = "Used for imported or mistaken entries, which must stay visible so they can be investigated. Compensations cannot be recorded this way.")
  ResponseEntity<FactOutcome> fact(OrganizationAccess access,
      @Parameter(required = true, description = IdempotencyHeader.HELP) @RequestHeader(name = IdempotencyHeader.NAME, required = false) String key,
      @Valid @RequestBody FactRequest body) {
    EventType type = EventType.fromDb(body.type());
    requireSign(type, body.quantity());
    Times.happened("occurredAt", body.occurredAt());
    if (type != EventType.OPENING_BALANCE && body.documentRef() == null) {
      throw problem("documentRef is required for this type.");
    }
    var event = new NewInventoryEvent(body.transactionId(), type, new PositionRef(body.facility(), body.zone(), body.sku()), body.quantity(),
        body.documentRef(), body.occurredAt(), body.reportedActor(), body.counterparty(), null);
    FactOutcome outcome = operations.recordFact(OperationContext.of(access), new RecordFact(IdempotencyHeader.require(key), event));
    return created(access, outcome.transactionId(), outcome.replayed(), outcome);
  }

  private static <T> ResponseEntity<T> created(OrganizationAccess access, String transactionId, boolean replayed, T body) {
    if (replayed) return ResponseEntity.ok(body);
    return ResponseEntity.created(URI.create("/api/v1/organizations/" + access.organization().organizationId() + "/transactions/" + transactionId)).body(body);
  }

  private static void requireSign(EventType type, int quantity) {
    if (!type.accepts(quantity)) throw problem("A " + type.dbValue().replace('_', ' ') + " cannot have a quantity of " + quantity + ".");
  }

  private static OperationRejectedException problem(String text) {
    return new OperationRejectedException(RejectionReason.INVALID_REQUEST, text, Map.of("problem", text));
  }
}
