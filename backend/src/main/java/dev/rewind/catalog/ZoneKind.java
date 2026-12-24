package dev.rewind.catalog;

/** Operational zone kinds. Only storage and picking zones hold ledger stock. */
public enum ZoneKind {
  RECEIVING, STORAGE, PICKING, PACKING, DISPATCH;

  public String dbValue() {
    return name().toLowerCase();
  }

  public boolean holdsStock() {
    return this == STORAGE || this == PICKING;
  }

  public static ZoneKind fromDb(String value) {
    return valueOf(value.toUpperCase());
  }
}
