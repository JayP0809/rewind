package dev.rewind.history;

import java.util.List;

/**
 * A retrospective reading of one position at a boundary: what was recorded then, and the same
 * state read with compensations recorded later that neutralize events at or before the
 * boundary. The recorded value never changes; the corrected one is an interpretation.
 */
public record CorrectedBalance(long sequence, Long recorded, Long corrected, List<String> laterCompensations) {}
