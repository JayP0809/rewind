package dev.rewind.evidence;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * A physical count to record. {@code sku} is set only when the count really was of one SKU; a
 * whole-zone count leaves it null and is never split by SKU.
 */
public record NewPhysicalCount(String countRef, String facility, String zone, String sku, int countedQuantity, Instant observedAt, String source) {

  static final Pattern REF = Pattern.compile("^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$");

  public NewPhysicalCount {
    Objects.requireNonNull(countRef, "countRef");
    if (countRef.length() > 64 || !REF.matcher(countRef).matches()) throw new IllegalArgumentException("countRef has an invalid format");
    Objects.requireNonNull(facility, "facility");
    Objects.requireNonNull(zone, "zone");
    if (countedQuantity < 0 || countedQuantity > 10_000_000) throw new IllegalArgumentException("countedQuantity is outside 0..10000000");
    Objects.requireNonNull(observedAt, "observedAt");
    observedAt = observedAt.truncatedTo(ChronoUnit.MICROS);
    Objects.requireNonNull(source, "source");
    if (source.isEmpty() || source.length() > 200) throw new IllegalArgumentException("source must be 1 to 200 characters");
  }

  public static NewPhysicalCount wholeZone(String countRef, String facility, String zone, int countedQuantity, Instant observedAt, String source) {
    return new NewPhysicalCount(countRef, facility, zone, null, countedQuantity, observedAt, source);
  }
}
