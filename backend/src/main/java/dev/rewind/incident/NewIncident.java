package dev.rewind.incident;

import dev.rewind.catalog.PositionRef;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.regex.Pattern;

/** A detected duplicate posting to record: the original event, the flagged duplicate and the evidence. */
public record NewIncident(String incidentRef, String title, PositionRef position, String originalTransactionId, String flaggedTransactionId,
    Instant detectedAt, String detectedBy, List<String> evidenceCountRefs) {

  static final Pattern REF = Pattern.compile("^INC-[A-Z0-9]{1,16}$");

  public NewIncident {
    Objects.requireNonNull(incidentRef, "incidentRef");
    if (!REF.matcher(incidentRef).matches()) throw new IllegalArgumentException("incidentRef has an invalid format");
    Objects.requireNonNull(title, "title");
    if (title.isEmpty() || title.length() > 200) throw new IllegalArgumentException("title must be 1 to 200 characters");
    Objects.requireNonNull(position, "position");
    Objects.requireNonNull(originalTransactionId, "originalTransactionId");
    Objects.requireNonNull(flaggedTransactionId, "flaggedTransactionId");
    if (originalTransactionId.equals(flaggedTransactionId)) throw new IllegalArgumentException("the original and the flagged event must differ");
    Objects.requireNonNull(detectedAt, "detectedAt");
    Objects.requireNonNull(detectedBy, "detectedBy");
    evidenceCountRefs = List.copyOf(evidenceCountRefs);
  }
}
