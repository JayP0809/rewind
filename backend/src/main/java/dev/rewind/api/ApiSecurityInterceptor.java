package dev.rewind.api;

import dev.rewind.access.AccessDenial;
import dev.rewind.access.AccessDeniedException;
import dev.rewind.access.AccessService;
import dev.rewind.access.AuthenticatedIdentity;
import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.RequiresPermission;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.platform.api.RequestAttributeNames;
import dev.rewind.platform.events.ActivitySignal;
import dev.rewind.platform.limits.LimitProperties;
import dev.rewind.platform.limits.PersistentRateLimiter;
import dev.rewind.platform.limits.RateLimiter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

/**
 * Runs before every signed-in request: counts it against the person's rate limit (reads in memory,
 * changes in the database), then, for an
 * organization route, checks their membership and the route's permission. It runs before the
 * request is read or validated, so someone without access learns nothing about what is valid.
 */
class ApiSecurityInterceptor implements HandlerInterceptor {

  static final String ACCESS = "rewind.organizationAccess";

  private final AccessService access;
  private final RateLimiter limiter;
  private final PersistentRateLimiter durable;
  private final LimitProperties limits;

  private final ActivitySignal activity;

  ApiSecurityInterceptor(AccessService access, RateLimiter limiter, PersistentRateLimiter durable, LimitProperties limits, ActivitySignal activity) {
    this.activity = activity;
    this.durable = durable;
    this.access = access;
    this.limiter = limiter;
    this.limits = limits;
  }

  @Override
  public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
    if (!(SecurityContextHolder.getContext().getAuthentication() instanceof JwtAuthenticationToken token)) {
      throw new AccessDeniedException(AccessDenial.UNKNOWN_ACCOUNT);
    }
    AuthenticatedIdentity identity = AuthenticatedIdentity.from(token.getToken());
    String person = identity.fingerprint();
    boolean read = "GET".equals(request.getMethod()) || "HEAD".equals(request.getMethod());
    if (read) {
      limiter.acquire("read|" + person, limits.readsPerMinute(), Duration.ofMinutes(1));
    } else {
      durable.acquire("write|" + person, limits.writesPerMinute(), Duration.ofMinutes(1));
      durable.acquire("write-hour|" + person, limits.writesPerHour(), Duration.ofHours(1));
      durable.acquire("write-day|" + person, limits.writesPerDay(), Duration.ofDays(1));
    }

    @SuppressWarnings("unchecked")
    Map<String, String> path = (Map<String, String>) request.getAttribute(HandlerMapping.URI_TEMPLATE_VARIABLES_ATTRIBUTE);
    String organization = path == null ? null : path.get("organizationId");
    if (organization == null || !(handler instanceof HandlerMethod method)) return true;

    RequiresPermission required = method.getMethodAnnotation(RequiresPermission.class);
    if (required == null) throw new AccessDeniedException(AccessDenial.INSUFFICIENT_PERMISSION); // closed until decided
    UUID organizationId;
    try {
      organizationId = UUID.fromString(organization);
    } catch (IllegalArgumentException e) {
      throw new OperationRejectedException(RejectionReason.INVALID_REQUEST, "The organization id is not a UUID");
    }
    request.setAttribute(RequestAttributeNames.PERMISSION, required.value().name());
    OrganizationAccess granted = access.authorize(identity, organizationId, required.value());
    if (!read && request.getRequestURI().endsWith("/starter-dataset")) {
      durable.acquire("starter|" + person, limits.starterPerHour(), Duration.ofHours(1));
    }
    request.setAttribute(ACCESS, granted);
    return true;
  }

  /** After a request that could change something, so the background security check looks again. */
  @Override
  public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception failure) {
    if (!"GET".equals(request.getMethod()) && !"HEAD".equals(request.getMethod())) activity.mark();
  }
}
