package dev.rewind.catalog;

import java.util.Objects;
import java.util.regex.Pattern;

/**
 * Business reference to an inventory position: one SKU in one stock zone of one facility,
 * by organization-scoped codes (for example rtm / STO-B / SKU-20193).
 */
public record PositionRef(String facility, String zone, String sku) {

  static final Pattern FACILITY = Pattern.compile("^[a-z0-9]{2,12}$");
  static final Pattern ZONE = Pattern.compile("^[A-Z]{2,4}(-[A-Z0-9]{1,4})?$");
  static final Pattern SKU = Pattern.compile("^[A-Z0-9]+(-[A-Z0-9]+)*$");

  public PositionRef {
    require(FACILITY, facility, "facility");
    require(ZONE, zone, "zone");
    require(SKU, sku, "sku");
    if (sku.length() > 32) throw new IllegalArgumentException("sku is longer than 32 characters");
  }

  static void require(Pattern pattern, String value, String field) {
    Objects.requireNonNull(value, field);
    if (!pattern.matcher(value).matches()) throw new IllegalArgumentException(field + " has an invalid format: " + value);
  }

  @Override
  public String toString() {
    return facility + "/" + zone + "/" + sku;
  }
}
