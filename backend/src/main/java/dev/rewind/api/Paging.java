package dev.rewind.api;

import io.swagger.v3.oas.annotations.Parameter;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.List;

/** Which page of a list to return. Pages start at 0; a page holds at most 100 items. */
public record Paging(
    @Parameter(description = "Page number, starting at 0") @Min(0) @Max(10000) Integer page,
    @Parameter(description = "Items per page, 1 to 100 (default 25)") @Min(1) @Max(100) Integer size) {

  public Paging {
    if (page == null) page = 0;
    if (size == null) size = 25;
  }

  public long offset() {
    return (long) page * size;
  }

  /** A page of an already computed list. */
  public <T> PageResponse<T> of(List<T> all) {
    int from = (int) Math.min(offset(), all.size());
    return response(all.subList(from, Math.min(from + size, all.size())), all.size());
  }

  /** A page the database already cut. */
  public <T> PageResponse<T> response(List<T> items, long total) {
    return new PageResponse<>(List.copyOf(items), page, size, total, (int) ((total + size - 1) / size));
  }

  public record PageResponse<T>(List<T> items, int page, int size, long totalItems, int totalPages) {}
}
