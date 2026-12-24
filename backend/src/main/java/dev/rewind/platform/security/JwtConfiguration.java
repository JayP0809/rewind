package dev.rewind.platform.security;

import com.nimbusds.jose.jwk.source.JWKSource;
import com.nimbusds.jose.jwk.source.JWKSourceBuilder;
import com.nimbusds.jose.proc.SecurityContext;
import com.nimbusds.jose.util.DefaultResourceRetriever;
import java.net.MalformedURLException;
import java.net.URI;
import java.net.URL;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

/**
 * Builds the token decoder only when sign-in is enabled. It accepts RS256 only (so {@code alg:
 * none} and HMAC tokens are rejected) and applies {@link TokenValidation}. Without the enabling
 * property no decoder exists and no token is read.
 *
 * <p>Signing keys, and how rotation behaves:
 * <ul>
 * <li>The issuer's public keys are fetched when first needed and reused for five minutes, so a
 * removed key stops being accepted within that time.</li>
 * <li>A token naming a key that is not in the cache triggers a refresh, so a new signing key works
 * without a restart.</li>
 * <li>Refreshes are rate limited (two per 30 seconds), so invented key ids cannot make this server
 * hammer the provider. A real rotation during such abuse is picked up within 30 seconds.</li>
 * <li>Without usable keys every token is refused. Cached keys are not extended past their lifetime
 * when the provider is unreachable.</li>
 * </ul>
 */
@Configuration
public class JwtConfiguration {

  private static final Logger LOG = LoggerFactory.getLogger(JwtConfiguration.class);

  private static final Duration KEY_LIFETIME = Duration.ofMinutes(5);
  private static final Duration REFRESH_WAIT = Duration.ofSeconds(15);
  private static final Duration MIN_REFRESH_INTERVAL = Duration.ofSeconds(30);
  private static final int HTTP_TIMEOUT_MILLIS = 5_000;
  private static final int MAX_KEY_SET_BYTES = 64 * 1024;

  @Bean
  @ConditionalOnProperty(name = "rewind.auth.enabled", havingValue = "true")
  JwtDecoder jwtDecoder(AuthProperties properties) {
    return decoder(properties, KEY_LIFETIME);
  }

  /** Package-private so a test can watch a withdrawn key stop working without waiting minutes. */
  JwtDecoder decoder(AuthProperties properties, Duration keyLifetime) {
    NimbusJwtDecoder decoder = NimbusJwtDecoder.withJwkSource(keys(properties.jwksUri(), keyLifetime)).jwsAlgorithm(SignatureAlgorithm.RS256).build();
    decoder.setJwtValidator(TokenValidation.validator(properties));
    return token -> {
      try {
        return decoder.decode(token);
      } catch (BadJwtException e) {
        throw e;
      } catch (JwtException e) {
        // The keys could not be obtained. Refuse the token (fail closed); never log the token itself.
        LOG.warn("Sign-in token refused because signing keys were unavailable: {}", e.getMessage());
        throw new BadJwtException("Signing keys unavailable", e);
      }
    };
  }

  private static JWKSource<SecurityContext> keys(String jwksUri, Duration lifetime) {
    URL url;
    try {
      url = URI.create(jwksUri).toURL();
    } catch (MalformedURLException | IllegalArgumentException e) {
      throw new IllegalStateException("The signing key address is not a valid URL", e);
    }
    return JWKSourceBuilder.create(url, new DefaultResourceRetriever(HTTP_TIMEOUT_MILLIS, HTTP_TIMEOUT_MILLIS, MAX_KEY_SET_BYTES))
        .cache(lifetime.toMillis(), Math.min(REFRESH_WAIT.toMillis(), lifetime.toMillis()))
        .refreshAheadCache(false)
        .rateLimited(Math.min(MIN_REFRESH_INTERVAL.toMillis(), lifetime.toMillis() / 2))
        .build();
  }
}
