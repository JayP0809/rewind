package dev.rewind.access;

public enum MembershipStatus {
  ACTIVE("active"), SUSPENDED("suspended"), REMOVED("removed");

  private final String dbValue;

  MembershipStatus(String dbValue) {
    this.dbValue = dbValue;
  }

  public String dbValue() {
    return dbValue;
  }

  public static MembershipStatus fromDb(String value) {
    for (MembershipStatus s : values()) if (s.dbValue.equals(value)) return s;
    throw new IllegalArgumentException("Unknown membership status");
  }
}
