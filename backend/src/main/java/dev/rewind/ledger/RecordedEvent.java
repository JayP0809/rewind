package dev.rewind.ledger;

import dev.rewind.catalog.PositionRef;
import java.time.Instant;

/** An event as recorded: its authoritative sequence and recorded time are set. */
public record RecordedEvent(
    long id,
    long sequence,
    String transactionId,
    EventType type,
    int schemaVersion,
    long positionId,
    PositionRef position,
    int quantity,
    String documentRef,
    Instant occurredAt,
    Instant recordedAt,
    String reportedActor,
    String counterparty,
    String compensatesTransactionId) {}
