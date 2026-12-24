package dev.rewind.platform.security;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Sign-in settings (Clerk session tokens), validated when the application starts.
 *
 * <p>Fail closed: sign-in is {@code enabled=false} unless explicitly turned on, and when it is
 * off every identity endpoint refuses every request, whatever it carries. There is no bypass,
 * "development user" or debug switch. When it is on, an incomplete or unsafe configuration stops
 * the application from starting rather than running with weaker checks.
 *
 * @param enabled whether bearer tokens are accepted
 * @param issuer the token issuer, Clerk's Frontend API URL (for example https://example.clerk.accounts.dev)
 * @param jwksUri where the issuer publishes its public signing keys; defaults to issuer + /.well-known/jwks.json
 * @param authorizedParties exact browser origins allowed to obtain tokens (the token's {@code azp} claim)
 */
@ConfigurationProperties("rewind.auth")
public record AuthProperties(boolean enabled, String issuer, String jwksUri, List<String> authorizedParties) {

  private static final Pattern ORIGIN = Pattern.compile("^https?://[a-z0-9.-]+(:\\d{1,5})?$");

  public AuthProperties {
    issuer = blankToNull(issuer);
    jwksUri = blankToNull(jwksUri);
    authorizedParties = authorizedParties == null ? List.of() : authorizedParties.stream().filter(o -> o != null && !o.isBlank()).map(String::trim).toList();
    if (enabled) {
      if (issuer == null) throw new IllegalArgumentException("rewind.auth.issuer is required when sign-in is enabled");
      requireHttps(issuer, "rewind.auth.issuer", false);
      if (issuer.endsWith("/")) throw new IllegalArgumentException("rewind.auth.issuer must not end with a slash");
      if (jwksUri == null) jwksUri = issuer + "/.well-known/jwks.json";
      requireHttps(jwksUri, "rewind.auth.jwks-uri", true);
      if (authorizedParties.isEmpty()) throw new IllegalArgumentException("rewind.auth.authorized-parties must list at least one browser origin when sign-in is enabled");
      for (String origin : authorizedParties) {
        if (!ORIGIN.matcher(origin).matches()) throw new IllegalArgumentException("rewind.auth.authorized-parties entries must be exact origins such as https://rewind.example");
      }
    }
  }

  /** Sign-in off: nothing is configured and nothing is accepted. */
  public static AuthProperties disabled() {
    return new AuthProperties(false, null, null, List.of());
  }

  private static String blankToNull(String value) {
    return value == null || value.isBlank() ? null : value.trim();
  }

  /** The issuer must be https. Key locations must be https too, except a loopback address for local development and tests. */
  private static void requireHttps(String value, String name, boolean allowLoopbackHttp) {
    URI uri;
    try {
      uri = URI.create(value);
    } catch (IllegalArgumentException e) {
      throw new IllegalArgumentException(name + " is not a valid URL");
    }
    String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
    String host = uri.getHost();
    if (host == null || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) {
      throw new IllegalArgumentException(name + " must be a plain URL without credentials, query or fragment");
    }
    boolean loopback = host.equals("localhost") || host.equals("127.0.0.1") || host.equals("[::1]");
    if (!scheme.equals("https") && !(allowLoopbackHttp && scheme.equals("http") && loopback)) {
      throw new IllegalArgumentException(name + " must use https");
    }
  }

  @Override
  public String toString() {
    return "AuthProperties[enabled=" + enabled + ", issuer=" + issuer + "]";
  }
}
