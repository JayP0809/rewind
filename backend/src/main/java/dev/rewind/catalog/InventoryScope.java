package dev.rewind.catalog;

/**
 * Which positions a query lists: any combination of facility code, zone code and SKU, each
 * optional. A scope selects positions, never events, so every event of a listed position is
 * always included in its balance.
 */
public record InventoryScope(String facility, String zone, String sku) {

  public static final InventoryScope ALL = new InventoryScope(null, null, null);

  public InventoryScope {
    if (facility != null) PositionRef.require(PositionRef.FACILITY, facility, "facility");
    if (zone != null) PositionRef.require(PositionRef.ZONE, zone, "zone");
    if (sku != null) PositionRef.require(PositionRef.SKU, sku, "sku");
  }

  public static InventoryScope facility(String facility) {
    return new InventoryScope(facility, null, null);
  }

  public static InventoryScope of(PositionRef ref) {
    return new InventoryScope(ref.facility(), ref.zone(), ref.sku());
  }

  /** SQL condition over aliases f (facility), z (zone) and pr (product), with named parameters. */
  public static final String SQL = """
      (cast(:facility as text) is null or f.code = :facility)
      and (cast(:zone as text) is null or z.code = :zone)
      and (cast(:sku as text) is null or pr.sku = :sku)""";
}
