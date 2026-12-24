package dev.rewind.platform.api;

import java.time.Instant;
import java.util.List;

/**
 * The single error format of the Rewind API. It never carries stack traces,
 * exception class names or internal messages.
 *
 * @param status HTTP status code
 * @param code stable machine-readable code, for example {@code VALIDATION_FAILED}
 * @param message safe, human-readable summary
 * @param path request path
 * @param timestamp when the error was produced
 * @param fieldErrors validation problems, empty when not applicable
 * @param details extra facts a client can act on (for example the current version), empty when none
 */
public record ApiError(int status, String code, String message, String path, Instant timestamp, List<FieldError> fieldErrors,
    java.util.Map<String, Object> details) {

  public ApiError {
    fieldErrors = List.copyOf(fieldErrors);
    details = java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(details));
  }

  public static ApiError of(int status, String code, String message, String path) {
    return new ApiError(status, code, message, path, Instant.now(), List.of(), java.util.Map.of());
  }

  /** One invalid field or parameter. */
  public record FieldError(String field, String message) {}
}
