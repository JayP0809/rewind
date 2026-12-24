package dev.rewind.evidence;

import java.time.Instant;

/** A recorded physical count: evidence about what was on the shelf, not a ledger balance. */
public record PhysicalCount(long id, String countRef, String facility, String zone, String sku, String scope, int countedQuantity, Instant observedAt,
    Instant recordedAt, String source) {}
