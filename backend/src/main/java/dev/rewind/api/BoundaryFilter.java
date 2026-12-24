package dev.rewind.api;

import dev.rewind.history.Boundary;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import io.swagger.v3.oas.annotations.Parameter;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.format.annotation.DateTimeFormat;

/** A point in history. At most one may be given; none means now. */
record BoundaryFilter(
    @Parameter(description = "true for the opening balances, before any movement") Boolean opening,
    @Parameter(description = "After the event with this recorded sequence") @Min(0) Long sequence,
    @Parameter(description = "Just before this transaction") @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String beforeTransaction,
    @Parameter(description = "Just after this transaction") @Pattern(regexp = Formats.BUSINESS_ID) @Size(max = 64) String afterTransaction,
    @Parameter(description = "Everything recorded by this time, for example 2026-11-30T14:00:00Z") @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) Instant recordedAt) {

  Boundary boundary() {
    Times.searchable("recordedAt", recordedAt);
    List<Boundary> chosen = new ArrayList<>();
    if (Boolean.TRUE.equals(opening)) chosen.add(Boundary.opening());
    if (sequence != null) chosen.add(Boundary.atSequence(sequence));
    if (beforeTransaction != null) chosen.add(Boundary.before(beforeTransaction));
    if (afterTransaction != null) chosen.add(Boundary.after(afterTransaction));
    if (recordedAt != null) chosen.add(Boundary.recordedBy(recordedAt));
    if (chosen.size() > 1) {
      throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "More than one point in history",
          Map.of("problem", "Give only one of opening, sequence, beforeTransaction, afterTransaction or recordedAt."));
    }
    return chosen.isEmpty() ? Boundary.current() : chosen.getFirst();
  }
}
