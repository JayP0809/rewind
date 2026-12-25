package dev.rewind.platform.security;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtIssuerValidator;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;

/**
 * Everything checked on a token after its signature verifies (the decoder accepts RS256 only and
 * takes keys from the issuer's published key set). A token must have been issued by the
 * configured issuer for this API ({@code aud}), to one of the configured applications
 * ({@code azp}), be within its validity window, carry a subject and an issue time, and be
 * short-lived. An ID token names the application as its audience, so it is refused here.
 *
 * <p>Also refused: a machine's own token ({@code gty} of client credentials), because only a
 * person may use a workspace; a session that is still {@code pending} ({@code sts}); and an
 * impersonation token ({@code act}), because the audit trail could not tell the impersonator
 * from the person.
 */
final class TokenValidation {

  /** Clock difference tolerated between the identity provider and this server. */
  static final Duration CLOCK_SKEW = Duration.ofSeconds(10);
  /** The API's tokens are configured to live five minutes or less; a longer one is refused. */
  static final Duration MAX_LIFETIME = Duration.ofMinutes(5);

  // Why a token was refused, for the security event record only; a client is never told.
  static final String NO_PERIOD = "The token has no validity period.";
  static final String BAD_SUBJECT = "The token has no valid subject.";
  static final String TOO_LONG = "The token lives too long.";
  static final String FUTURE = "The token was issued in the future.";
  static final String WRONG_APPLICATION = "The token was not issued to an authorized application.";
  static final String WRONG_AUDIENCE = "The token is not for this API.";
  static final String NOT_A_PERSON = "The token does not belong to a person.";
  static final String SESSION_PENDING = "The session is not finished signing in.";
  static final String IMPERSONATED = "The token impersonates another person.";

  private TokenValidation() {}

  static OAuth2TokenValidator<Jwt> validator(AuthProperties properties) {
    return new DelegatingOAuth2TokenValidator<>(
        new JwtTimestampValidator(CLOCK_SKEW),
        new JwtIssuerValidator(properties.issuer()),
        required(properties.audience(), properties.authorizedParties()));
  }

  private static OAuth2TokenValidator<Jwt> required(String audience, List<String> authorizedParties) {
    return jwt -> {
      Instant exp = jwt.getExpiresAt();
      Instant iat = jwt.getIssuedAt();
      String sub = jwt.getSubject();
      String azp = jwt.getClaimAsString("azp");
      if (exp == null || iat == null) return failure(NO_PERIOD);
      if (sub == null || sub.isBlank() || sub.length() > 255) return failure(BAD_SUBJECT);
      if (Duration.between(iat, exp).compareTo(MAX_LIFETIME) > 0) return failure(TOO_LONG);
      if (iat.isAfter(Instant.now().plus(CLOCK_SKEW))) return failure(FUTURE);
      if (jwt.getAudience() == null || !jwt.getAudience().contains(audience)) return failure(WRONG_AUDIENCE);
      if (azp == null || !authorizedParties.contains(azp)) return failure(WRONG_APPLICATION);
      if ("client-credentials".equals(jwt.getClaims().get("gty"))) return failure(NOT_A_PERSON);
      if ("pending".equals(jwt.getClaims().get("sts"))) return failure(SESSION_PENDING);
      if (jwt.getClaims().get("act") != null) return failure(IMPERSONATED);
      return OAuth2TokenValidatorResult.success();
    };
  }

  private static OAuth2TokenValidatorResult failure(String description) {
    return OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token", description, null));
  }
}
