package dev.rewind.ledger;

import dev.rewind.catalog.PositionRef;

/**
 * The balance of one position: its opening quantity (null when none is recorded), the net of
 * every later movement, and the resulting quantity, which is null (unknown, never zero) when
 * the opening is unknown. Negative quantities are possible: they are recorded facts.
 */
public record PositionBalance(long positionId, PositionRef position, Long openingQuantity, long netChange, long lastSequence, long eventCount) {

  public Long quantity() {
    return openingQuantity == null ? null : openingQuantity + netChange;
  }

  public boolean known() {
    return openingQuantity != null;
  }
}
