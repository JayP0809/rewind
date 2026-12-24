package dev.rewind.recovery;

import java.time.Instant;
import java.util.UUID;

/**
 * A reviewed recovery plan issued by the server. {@code previewId} and {@code planDigest} are
 * null when the incident is not approvable (nothing is stored then). To approve, a caller
 * presents both; the server checks them against its own stored preview and the current state.
 */
public record RecoveryPreview(UUID previewId, String planDigest, Instant createdAt, Instant expiresAt, RecoveryAssessment assessment) {}
