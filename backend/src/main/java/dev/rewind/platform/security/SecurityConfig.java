package dev.rewind.platform.security;

import dev.rewind.platform.api.ApiError;
import dev.rewind.platform.config.RewindProperties;
import dev.rewind.platform.events.SecurityEvents;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.authorization.AuthorizationManager;
import org.springframework.security.web.access.intercept.RequestAuthorizationContext;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtValidationException;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.security.oauth2.server.resource.web.BearerTokenResolver;
import org.springframework.security.oauth2.server.resource.web.DefaultBearerTokenResolver;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.security.web.header.writers.CrossOriginOpenerPolicyHeaderWriter.CrossOriginOpenerPolicy;
import org.springframework.security.web.header.writers.CrossOriginResourcePolicyHeaderWriter.CrossOriginResourcePolicy;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import tools.jackson.databind.ObjectMapper;

/**
 * Default-deny HTTP security. Only the read-only health, info and status endpoints are open to
 * anyone. Everything else, including every future endpoint until it is explicitly authorized, is
 * refused with an {@link ApiError}.
 *
 * <p>When sign-in is enabled (see {@link AuthProperties}), the account and organization paths
 * accept an access token as a bearer token, verified here (signature, issuer, audience, expiry,
 * authorized party). This layer only establishes who is calling; membership and the route's
 * permission are checked for every request by the API's access interceptor. Tokens are read only
 * on those paths, so a stray or invalid token never affects the public endpoints. When sign-in is
 * disabled no token is read at all. Only GET and POST are used; every other method is refused. The
 * API is stateless: no sessions, cookies or CSRF tokens.
 *
 * <p>The API documentation has its own chain and exists only when it is switched on.
 */
@Configuration
public class SecurityConfig {

  /** Paths anyone may read. Nothing here changes state or reveals configuration. */
  static final String[] PUBLIC_READ = {"/actuator/health", "/actuator/health/liveness", "/actuator/health/readiness", "/actuator/info", "/api/v1/status"};

  /** Paths that need a verified token (only registered when sign-in is enabled). */
  static final String[] SIGNED_IN = {"/api/v1/me", "/api/v1/me/**", "/api/v1/organizations/**"};

  /** The API description and its viewer. They hold no data. */
  static final String[] DOCS = {"/v3/api-docs", "/v3/api-docs/**", "/v3/api-docs.yaml", "/swagger-ui.html", "/swagger-ui/**"};

  /**
   * Read-only access to the documentation, with a content policy that allows only the viewer's own
   * files. Absent unless {@code rewind.api-docs.enabled}, in which case these paths are refused.
   */
  @Bean
  @Order(1)
  @ConditionalOnProperty(name = "rewind.api-docs.enabled", havingValue = "true")
  SecurityFilterChain apiDocs(HttpSecurity http) throws Exception {
    return http
        .securityMatcher(DOCS)
        .csrf(c -> c.disable())
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        .headers(h -> h
            .referrerPolicy(r -> r.policy(ReferrerPolicy.NO_REFERRER))
            .contentSecurityPolicy(p -> p.policyDirectives("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                + "img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")))
        .authorizeHttpRequests(a -> {
          a.requestMatchers(HttpMethod.GET, DOCS).permitAll();
          a.anyRequest().denyAll();
        })
        .build();
  }

  @Bean
  @Order(2)
  SecurityFilterChain api(HttpSecurity http, ObjectMapper json, AuthProperties auth, ObjectProvider<JwtDecoder> decoder,
      ObjectProvider<SecurityEvents> events, @Value("${rewind.metrics.scrape-token:}") String scrapeToken) throws Exception {
    AuthorizationManager<RequestAuthorizationContext> scraper = scraper(scrapeToken);
    boolean signIn = auth.enabled() && decoder.getIfAvailable() != null;
    if (auth.enabled() && !signIn) throw new IllegalStateException("Sign-in is enabled but no token decoder is configured");
    http
        .csrf(c -> c.disable())
        .httpBasic(b -> b.disable())
        .formLogin(f -> f.disable())
        .logout(l -> l.disable())
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        .cors(c -> {})
        .headers(h -> h
            .referrerPolicy(r -> r.policy(ReferrerPolicy.NO_REFERRER))
            .contentSecurityPolicy(p -> p.policyDirectives("default-src 'none'; frame-ancestors 'none'"))
            .permissionsPolicyHeader(p -> p.policy("camera=(), microphone=(), geolocation=(), payment=(), usb=()"))
            // The answers are for the app's own cross-origin requests (CORS), never for embedding.
            .crossOriginResourcePolicy(p -> p.policy(CrossOriginResourcePolicy.SAME_ORIGIN))
            .crossOriginOpenerPolicy(p -> p.policy(CrossOriginOpenerPolicy.SAME_ORIGIN)))
        .authorizeHttpRequests(a -> {
          a.requestMatchers(HttpMethod.GET, PUBLIC_READ).permitAll();
          a.requestMatchers(HttpMethod.GET, "/actuator/prometheus").access(scraper);
          a.requestMatchers(HttpMethod.OPTIONS, "/api/v1/status").permitAll();
          a.requestMatchers(HttpMethod.OPTIONS, SIGNED_IN).permitAll();
          if (signIn) {
            a.requestMatchers(HttpMethod.GET, SIGNED_IN).authenticated();
            a.requestMatchers(HttpMethod.POST, SIGNED_IN).authenticated();
          }
          a.anyRequest().denyAll();
        })
        .exceptionHandling(e -> e
            .authenticationEntryPoint((req, res, ex) -> unauthenticated(json, req, res, signIn, false))
            .accessDeniedHandler((req, res, ex) -> write(json, req, res, 403, "ACCESS_DENIED", "This request is not allowed.")));
    if (signIn) {
      http.oauth2ResourceServer(o -> o
          .bearerTokenResolver(signedInPathsOnly())
          .jwt(j -> j.decoder(decoder.getObject()).jwtAuthenticationConverter(jwt -> new JwtAuthenticationToken(jwt, List.of())))
          .authenticationEntryPoint((req, res, ex) -> {
            events.ifAvailable(e -> e.record(SecurityEvents.Category.AUTHENTICATION, refusal(ex), null, null, null, null, null));
            unauthenticated(json, req, res, true, true);
          }));
    }
    return http.build();
  }

  /**
   * Metrics for a Prometheus server: counts and timings only, no identifiers. Readable
   * with the configured scrape token and by nobody else; without a token, by nobody at all.
   */
  static AuthorizationManager<RequestAuthorizationContext> scraper(String scrapeToken) {
    if (!scrapeToken.isBlank() && scrapeToken.length() < 32) {
      throw new IllegalStateException("rewind.metrics.scrape-token must be at least 32 characters");
    }
    byte[] expected = scrapeToken.isBlank() ? null : ("Bearer " + scrapeToken).getBytes(StandardCharsets.UTF_8);
    return (authentication, context) -> {
      String sent = context.getRequest().getHeader("Authorization");
      return new AuthorizationDecision(expected != null && sent != null
          && MessageDigest.isEqual(expected, sent.getBytes(StandardCharsets.UTF_8)));
    };
  }

  /** Which kind of check a refused token failed. Recorded as evidence; a client is never told. */
  static String refusal(Exception failure) {
    for (Throwable t = failure; t != null; t = t.getCause()) {
      if (t instanceof JwtValidationException invalid) {
        for (var error : invalid.getErrors()) {
          String why = String.valueOf(error.getDescription());
          if (why.startsWith("Jwt expired")) return "TOKEN_EXPIRED";
          if (why.startsWith("Jwt used before")) return "TOKEN_NOT_YET_VALID";
          if (why.equals(TokenValidation.FUTURE)) return "TOKEN_NOT_YET_VALID";
          if (why.contains("iss claim")) return "TOKEN_WRONG_ISSUER";
          if (why.equals(TokenValidation.WRONG_APPLICATION)) return "TOKEN_WRONG_ORIGIN"; // recorded name kept: existing records and rules use it
          if (why.equals(TokenValidation.WRONG_AUDIENCE)) return "TOKEN_WRONG_AUDIENCE";
          if (why.equals(TokenValidation.NOT_A_PERSON)) return "TOKEN_NOT_A_PERSON";
          if (why.equals(TokenValidation.TOO_LONG)) return "TOKEN_TOO_LONG_LIVED";
          if (why.equals(TokenValidation.SESSION_PENDING)) return "TOKEN_SESSION_PENDING";
          if (why.equals(TokenValidation.IMPERSONATED)) return "TOKEN_IMPERSONATION";
        }
        return "TOKEN_INVALID_CLAIMS";
      }
      if ("Signing keys unavailable".equals(t.getMessage())) return "SIGNING_KEYS_UNAVAILABLE";
    }
    return "TOKEN_UNREADABLE";
  }

  /** Reads a bearer token only on the signed-in paths; everywhere else a token is ignored, never trusted or required. */
  private static BearerTokenResolver signedInPathsOnly() {
    DefaultBearerTokenResolver delegate = new DefaultBearerTokenResolver();
    delegate.setAllowFormEncodedBodyParameter(false);
    delegate.setAllowUriQueryParameter(false);
    var paths = PathPatternRequestMatcher.withDefaults();
    RequestMatcher signedIn = new OrRequestMatcher(java.util.Arrays.stream(SIGNED_IN)
        .flatMap(p -> java.util.stream.Stream.of(paths.matcher(HttpMethod.GET, p), paths.matcher(HttpMethod.POST, p)))
        .map(RequestMatcher.class::cast).toList());
    return req -> signedIn.matches(req) ? delegate.resolve(req) : null;
  }

  /** A refused sign-in: always the same short, safe message; the reason a token failed is never sent to the client. */
  private static void unauthenticated(ObjectMapper json, HttpServletRequest req, HttpServletResponse res, boolean signIn, boolean badToken) throws IOException {
    if (signIn) res.setHeader("WWW-Authenticate", "Bearer");
    if (!signIn) {
      write(json, req, res, 401, "AUTHENTICATION_REQUIRED", "Sign-in is not available on this server.");
    } else if (badToken) {
      write(json, req, res, 401, "INVALID_TOKEN", "The sign-in token was not accepted. Sign in again.");
    } else {
      write(json, req, res, 401, "AUTHENTICATION_REQUIRED", "Sign in to use this.");
    }
  }

  /** Cross-origin access for the configured frontend origins only (none by default). */
  @Bean
  CorsConfigurationSource corsConfigurationSource(RewindProperties properties) {
    UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
    List<String> origins = properties.cors().allowedOrigins();
    if (origins.isEmpty()) return source;
    CorsConfiguration config = new CorsConfiguration();
    config.setAllowedOrigins(origins);
    config.setAllowedMethods(List.of("GET"));
    config.setAllowCredentials(false);
    config.setMaxAge(600L);
    source.registerCorsConfiguration("/api/v1/status", config);
    source.registerCorsConfiguration("/actuator/health/**", config);
    // Signed-in endpoints: bearer token in the Authorization header, no cookies.
    CorsConfiguration signedIn = new CorsConfiguration();
    signedIn.setAllowedOrigins(origins);
    signedIn.setAllowedMethods(List.of("GET", "POST"));
    signedIn.setAllowedHeaders(List.of("Authorization", "Content-Type", "Idempotency-Key"));
    signedIn.setExposedHeaders(List.of("Location", "Retry-After"));
    signedIn.setAllowCredentials(false);
    signedIn.setMaxAge(600L);
    for (String path : SIGNED_IN) source.registerCorsConfiguration(path, signedIn);
    return source;
  }

  private static void write(ObjectMapper json, HttpServletRequest req, HttpServletResponse res, int status, String code, String message) throws IOException {
    res.setStatus(status);
    res.setContentType(MediaType.APPLICATION_JSON_VALUE);
    json.writeValue(res.getOutputStream(), ApiError.of(status, code, message, req.getRequestURI()));
  }
}
