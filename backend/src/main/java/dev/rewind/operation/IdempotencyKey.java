package dev.rewind.operation;

import java.util.regex.Pattern;

/** Client-chosen key that identifies one intended operation; 8 to 128 characters of [A-Za-z0-9._:-]. */
public final class IdempotencyKey {

  private static final Pattern FORMAT = Pattern.compile("^[A-Za-z0-9._:-]{8,128}$");

  private IdempotencyKey() {}

  public static String require(String key) {
    if (key == null || !FORMAT.matcher(key).matches()) {
      throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "An idempotency key of 8 to 128 characters [A-Za-z0-9._:-] is required");
    }
    return key;
  }
}
