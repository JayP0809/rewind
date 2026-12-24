package dev.rewind.api;

import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import java.util.Map;

/** The Idempotency-Key header that every ledger change needs. */
final class IdempotencyHeader {

  static final String NAME = "Idempotency-Key";
  static final String HELP = "A key you choose for this change (8 to 128 of A-Z a-z 0-9 . _ : -). Repeating a request with the same key returns the first result and changes nothing.";

  private static final java.util.regex.Pattern FORMAT = java.util.regex.Pattern.compile("^[A-Za-z0-9._:-]{8,128}$");

  private IdempotencyHeader() {}

  static String require(String key) {
    if (key == null || !FORMAT.matcher(key).matches()) {
      throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "Missing or malformed idempotency key",
          Map.of("problem", "Send an Idempotency-Key header of 8 to 128 characters: letters, digits, dot, underscore, colon or hyphen."));
    }
    return key;
  }
}
