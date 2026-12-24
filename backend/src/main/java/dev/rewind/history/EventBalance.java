package dev.rewind.history;

import dev.rewind.ledger.RecordedEvent;

/** The recorded balance of an event's position immediately before and after it; null when unknown. */
public record EventBalance(RecordedEvent event, Long before, Long after) {}
