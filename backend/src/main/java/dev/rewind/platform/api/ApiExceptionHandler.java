package dev.rewind.platform.api;

import dev.rewind.access.AuthenticatedIdentity;
import dev.rewind.platform.events.SecurityEvents;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolationException;
import java.util.Comparator;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Maps every failure in a controller to {@link ApiError}. Unexpected errors are
 * logged on the server and answered with a generic message, so internal details
 * never reach the client.
 */
@RestControllerAdvice
public class ApiExceptionHandler {

  private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

  private final ObjectProvider<SecurityEvents> events;

  ApiExceptionHandler(ObjectProvider<SecurityEvents> events) {
    this.events = events;
  }

  /** Keeps evidence of a refused access or a reached limit; never request content. */
  private void record(SecurityEvents.Category category, String reason, HttpServletRequest req) {
    SecurityEvents recorder = events.getIfAvailable();
    if (recorder == null) return;
    AuthenticatedIdentity who = SecurityContextHolder.getContext().getAuthentication() instanceof JwtAuthenticationToken token
        ? AuthenticatedIdentity.from(token.getToken()) : null;
    recorder.record(category, reason, who == null ? null : who.issuer(), who == null ? null : who.subject(), who == null ? null : who.fingerprint(),
        namedOrganization(req), (String) req.getAttribute(RequestAttributeNames.PERMISSION));
  }

  private static java.util.UUID namedOrganization(HttpServletRequest req) {
    Object path = req.getAttribute(HandlerMapping.URI_TEMPLATE_VARIABLES_ATTRIBUTE);
    Object id = path instanceof java.util.Map<?, ?> m ? m.get("organizationId") : null;
    try {
      return id == null ? null : java.util.UUID.fromString(id.toString());
    } catch (IllegalArgumentException e) {
      return null;
    }
  }

  @ExceptionHandler(MethodArgumentNotValidException.class)
  ResponseEntity<ApiError> invalidBody(MethodArgumentNotValidException e, HttpServletRequest req) {
    List<ApiError.FieldError> fields = e.getBindingResult().getFieldErrors().stream()
        .map(f -> new ApiError.FieldError(f.getField(), f.isBindingFailure() ? "has the wrong format" : f.getDefaultMessage()))
        .sorted(Comparator.comparing(ApiError.FieldError::field))
        .toList();
    return validation(req, fields);
  }

  @ExceptionHandler(HandlerMethodValidationException.class)
  ResponseEntity<ApiError> invalidParameters(HandlerMethodValidationException e, HttpServletRequest req) {
    // A grouped parameter (a filter or a page) reports the field that is wrong, not the group.
    List<ApiError.FieldError> fields = e.getParameterValidationResults().stream()
        .flatMap(r -> r.getResolvableErrors().stream()
            .map(err -> new ApiError.FieldError(err instanceof org.springframework.validation.FieldError f ? f.getField()
                : r.getMethodParameter().getParameterName(),
                err instanceof org.springframework.validation.FieldError b && b.isBindingFailure() ? "has the wrong format" : err.getDefaultMessage())))
        .sorted(Comparator.comparing(ApiError.FieldError::field))
        .toList();
    return validation(req, fields);
  }

  @ExceptionHandler(ConstraintViolationException.class)
  ResponseEntity<ApiError> constraintViolation(ConstraintViolationException e, HttpServletRequest req) {
    List<ApiError.FieldError> fields = e.getConstraintViolations().stream()
        .map(v -> new ApiError.FieldError(v.getPropertyPath().toString(), v.getMessage()))
        .sorted(Comparator.comparing(ApiError.FieldError::field))
        .toList();
    return validation(req, fields);
  }

  @ExceptionHandler({HttpMessageNotReadableException.class, MissingServletRequestParameterException.class, MethodArgumentTypeMismatchException.class})
  ResponseEntity<ApiError> malformed(Exception e, HttpServletRequest req) {
    return respond(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST", "The request could not be read. Check its format and parameters.", req);
  }

  @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
  ResponseEntity<ApiError> method(HttpRequestMethodNotSupportedException e, HttpServletRequest req) {
    return respond(HttpStatus.METHOD_NOT_ALLOWED, "METHOD_NOT_ALLOWED", "This method is not supported for this path.", req);
  }

  @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
  ResponseEntity<ApiError> mediaType(HttpMediaTypeNotSupportedException e, HttpServletRequest req) {
    return respond(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE", "This content type is not supported.", req);
  }

  @ExceptionHandler(NoResourceFoundException.class)
  ResponseEntity<ApiError> notFound(NoResourceFoundException e, HttpServletRequest req) {
    return respond(HttpStatus.NOT_FOUND, "NOT_FOUND", "Nothing exists at this path.", req);
  }

  /** The only refusal details a client may see. Everything else stays in the server's records. */
  private static final java.util.Set<String> PUBLIC_DETAILS = java.util.Set.of("expectedVersion", "currentVersion", "position", "balance", "quantity",
      "eligibility", "cause", "reviewedPositionVersion", "currentPositionVersion", "ledgerReason", "problem", "limit");

  /**
   * Typed operation refusals. The reason's public code, a fixed plain message and a
   * few safe facts are returned: never the internal message, SQL, identifiers of other
   * organizations or a stack trace. A cross-organization reference looks exactly like a missing one.
   */
  @ExceptionHandler(dev.rewind.operation.OperationRejectedException.class)
  ResponseEntity<ApiError> rejected(dev.rewind.operation.OperationRejectedException e, HttpServletRequest req) {
    var reason = e.reason();
    var status = HttpStatus.valueOf(reason.httpStatus());
    java.util.Map<String, Object> details = new java.util.LinkedHashMap<>();
    if (!"not_found".equals(reason.publicCode())) {
      e.details().forEach((k, v) -> {
        if (PUBLIC_DETAILS.contains(k) && v != null) details.put(k, v instanceof Enum<?> en ? en.name() : v);
      });
    }
    ResponseEntity.BodyBuilder builder = ResponseEntity.status(status);
    if (reason.retryable()) builder.header("Retry-After", "1");
    return builder.body(new ApiError(status.value(), reason.publicCode().toUpperCase(java.util.Locale.ROOT), plain(reason.publicCode()), req.getRequestURI(),
        java.time.Instant.now(), List.of(), details));
  }

  private static String plain(String publicCode) {
    return switch (publicCode) {
      case "temporarily_unavailable" -> "The service is busy. Nothing was changed; the same request can be retried.";
      case "internal_error" -> "Something went wrong on the server. Nothing was changed by this request.";
      case "not_found" -> "The requested record does not exist.";
      case "version_conflict" -> "The stock changed since you last read it. Nothing was changed; read it again and retry.";
      case "idempotency_conflict" -> "That idempotency key was already used for a different request. Nothing was changed.";
      case "stale_preview" -> "The preview is out of date. Nothing was changed; create a new preview and review it.";
      case "invalid_preview" -> "The reviewed preview does not match. Nothing was changed.";
      case "already_recovered" -> "This mistake was already corrected. Nothing was changed.";
      case "recovery_not_eligible" -> "This incident cannot be corrected automatically. Nothing was changed.";
      case "evidence_not_acknowledged" -> "No physical count supports this correction. Confirm that you accept this before approving.";
      case "precondition_failed" -> "The stock records do not allow this change. Nothing was changed.";
      case "unsupported" -> "This is not supported. Nothing was changed.";
      case "workspace_full" -> "This workspace is full, so no new entry can be recorded. Nothing was changed. Mistakes can still be corrected.";
      case "workspace_not_empty" -> "This workspace already has data, so the starter data was not added.";
      case "starter_capacity_reached" -> "The server cannot add starter data to more workspaces right now. Nothing was changed.";
      default -> "The request was not applied. Nothing was changed.";
    };
  }

  @ExceptionHandler(dev.rewind.platform.limits.RateLimitedException.class)
  ResponseEntity<ApiError> rateLimited(dev.rewind.platform.limits.RateLimitedException e, HttpServletRequest req) {
    record(SecurityEvents.Category.LIMIT, "RATE_LIMITED", req);
    return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).header("Retry-After", Long.toString(e.retryAfterSeconds()))
        .body(ApiError.of(429, "RATE_LIMITED", "Too many requests. Nothing was changed; wait a moment and try again.", req.getRequestURI()));
  }

  @ExceptionHandler(dev.rewind.history.InvalidBoundaryException.class)
  ResponseEntity<ApiError> boundary(dev.rewind.history.InvalidBoundaryException e, HttpServletRequest req) {
    return respond(HttpStatus.BAD_REQUEST, "INVALID_BOUNDARY", "That point in history does not exist. Choose an event, sequence or time that was recorded.", req);
  }

  /** Every refusal looks the same: no account, no organization and no membership is ever confirmed or denied. */
  @ExceptionHandler(dev.rewind.access.AccessDeniedException.class)
  ResponseEntity<ApiError> accessDenied(dev.rewind.access.AccessDeniedException e, HttpServletRequest req) {
    record(SecurityEvents.Category.ACCESS, e.reason().name(), req);
    return respond(HttpStatus.FORBIDDEN, "ACCESS_DENIED", "You do not have access to this.", req);
  }

  @ExceptionHandler(dev.rewind.access.MembershipService.MembershipChangeException.class)
  ResponseEntity<ApiError> membershipChange(dev.rewind.access.MembershipService.MembershipChangeException e, HttpServletRequest req) {
    return respond(HttpStatus.CONFLICT, "MEMBERSHIP_CHANGE_REFUSED", e.getMessage(), req);
  }

  /**
   * No database connection in time, or a query that ran out of time: the server is busy, not
   * broken. These happen before or instead of any change, so saying "retry" is safe.
   * load tests found them answered as internal errors.
   */
  @ExceptionHandler({CannotGetJdbcConnectionException.class, CannotCreateTransactionException.class, QueryTimeoutException.class})
  ResponseEntity<ApiError> overloaded(Exception e, HttpServletRequest req) {
    log.warn("database unavailable on {} {}: {}", req.getMethod(), req.getRequestURI(), e.getClass().getSimpleName());
    return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).header("Retry-After", "2")
        .body(ApiError.of(503, "TEMPORARILY_UNAVAILABLE", plain("temporarily_unavailable"), req.getRequestURI()));
  }

  @ExceptionHandler(Exception.class)
  ResponseEntity<ApiError> unexpected(Exception e, HttpServletRequest req) {
    log.error("Unhandled error on {} {}", req.getMethod(), req.getRequestURI(), e);
    return respond(HttpStatus.INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", "Something went wrong on the server. Nothing was changed by this request.", req);
  }

  private static ResponseEntity<ApiError> validation(HttpServletRequest req, List<ApiError.FieldError> fields) {
    ApiError body = new ApiError(400, "VALIDATION_FAILED", "The request has invalid values.", req.getRequestURI(), java.time.Instant.now(), fields, java.util.Map.of());
    return ResponseEntity.badRequest().body(body);
  }

  private static ResponseEntity<ApiError> respond(HttpStatus status, String code, String message, HttpServletRequest req) {
    return ResponseEntity.status(status).body(ApiError.of(status.value(), code, message, req.getRequestURI()));
  }
}
