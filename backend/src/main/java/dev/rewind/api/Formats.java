package dev.rewind.api;

/** The formats of business identifiers accepted by the API (the same rules the database enforces). */
final class Formats {

  static final String FACILITY = "^[a-z0-9]{2,12}$";
  static final String ZONE = "^[A-Z]{2,4}(-[A-Z0-9]{1,4})?$";
  static final String SKU = "^[A-Z0-9]+(-[A-Z0-9]+)*$";
  static final String BUSINESS_ID = "^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$";
  static final String INCIDENT = "^INC-[A-Z0-9]{1,16}$";
  static final String DIGEST = "^[0-9a-f]{64}$";

  /** Free text a person may type: no control characters, broken characters or text-direction overrides. */
  static final String PLAIN_TEXT = "^[^\\p{Cc}\\p{Cs}\\u202A-\\u202E\\u2066-\\u2069]*$";

  private Formats() {}
}
