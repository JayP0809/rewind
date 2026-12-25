package dev.rewind.platform.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.JwtDecoder;

/**
 * How the decoder treats the identity provider's signing keys: cached, refreshed when a new key
 * appears, never fetched without limit, and failing closed. A local stand-in publishes the keys.
 */
class SigningKeyRotationTest {

  private static final String ISSUER = "https://idp.rotation-test.example";
  private static final String AUDIENCE = "https://rewind-test.example/api";
  private static final String CLIENT = "rewindTestApplication0000000000";

  private final AtomicInteger fetches = new AtomicInteger();
  private final AtomicBoolean unavailable = new AtomicBoolean();
  private volatile List<RSAKey> published = new ArrayList<>();
  private HttpServer server;
  private String jwksUri;

  @BeforeEach
  void start() throws Exception {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext("/jwks.json", exchange -> {
      fetches.incrementAndGet();
      byte[] body = new JWKSet(published.stream().<com.nimbusds.jose.jwk.JWK>map(RSAKey::toPublicJWK).toList()).toString()
          .getBytes(StandardCharsets.UTF_8);
      exchange.getResponseHeaders().add("Content-Type", "application/json");
      exchange.sendResponseHeaders(unavailable.get() ? 503 : 200, unavailable.get() ? -1 : body.length);
      if (!unavailable.get()) exchange.getResponseBody().write(body);
      exchange.close();
    });
    server.start();
    jwksUri = "http://127.0.0.1:" + server.getAddress().getPort() + "/jwks.json";
  }

  @AfterEach
  void stop() {
    server.stop(0);
  }

  private JwtDecoder decoder() {
    var properties = new AuthProperties(true, ISSUER, jwksUri, AUDIENCE, List.of(CLIENT));
    return new JwtConfiguration().jwtDecoder(properties);
  }

  private static RSAKey key(String id) throws Exception {
    return new RSAKeyGenerator(2048).keyID(id).generate();
  }

  private static String token(RSAKey key) throws Exception {
    Instant now = Instant.now();
    var jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.RS256).keyID(key.getKeyID()).build(), new JWTClaimsSet.Builder()
        .issuer(ISSUER).subject("user_rotation").claim("azp", CLIENT).audience(AUDIENCE).issueTime(Date.from(now)).expirationTime(Date.from(now.plusSeconds(60))).build());
    jwt.sign(new RSASSASigner(key));
    return jwt.serialize();
  }

  @Test
  void keysAreFetchedOnceAndReused() throws Exception {
    RSAKey first = key("k1");
    published = List.of(first);
    JwtDecoder decoder = decoder();
    for (int i = 0; i < 20; i++) assertThat(decoder.decode(token(first)).getSubject()).isEqualTo("user_rotation");
    assertThat(fetches).hasValue(1);
  }

  @Test
  void aNewSigningKeyIsAcceptedWithoutARestart() throws Exception {
    RSAKey old = key("k1");
    published = List.of(old);
    JwtDecoder decoder = decoder();
    decoder.decode(token(old));
    RSAKey next = key("k2");
    published = List.of(old, next);
    assertThat(decoder.decode(token(next)).getSubject()).isEqualTo("user_rotation");
    assertThat(decoder.decode(token(old)).getSubject()).isEqualTo("user_rotation");
    assertThat(fetches).hasValue(2);
  }

  @Test
  void aWithdrawnKeyStopsWorkingOnceTheCacheExpires() throws Exception {
    RSAKey old = key("k1");
    RSAKey next = key("k2");
    published = List.of(old);
    JwtDecoder decoder = new JwtConfiguration().decoder(new AuthProperties(true, ISSUER, jwksUri, AUDIENCE, List.of(CLIENT)), java.time.Duration.ofMillis(300));
    decoder.decode(token(old));
    published = List.of(next);
    Thread.sleep(600);
    assertThatThrownBy(() -> decoder.decode(token(old))).isInstanceOf(BadJwtException.class);
    assertThat(decoder.decode(token(next)).getSubject()).isEqualTo("user_rotation");
  }

  @Test
  void unknownKeyIdsCannotMakeTheServerHammerTheProvider() throws Exception {
    RSAKey real = key("k1");
    published = List.of(real);
    JwtDecoder decoder = decoder();
    decoder.decode(token(real));
    RSAKey forged = key("forged");
    String bad = token(forged);
    for (int i = 0; i < 25; i++) assertThatThrownBy(() -> decoder.decode(bad)).isInstanceOf(BadJwtException.class);
    assertThat(fetches.get()).isLessThanOrEqualTo(3);
    assertThat(decoder.decode(token(real)).getSubject()).as("real tokens still work").isEqualTo("user_rotation");
  }

  @Test
  void cachedKeysSurviveAShortProviderOutageButNothingIsAcceptedWithoutKeys() throws Exception {
    RSAKey real = key("k1");
    published = List.of(real);
    JwtDecoder warm = decoder();
    warm.decode(token(real));
    unavailable.set(true);
    assertThat(warm.decode(token(real)).getSubject()).isEqualTo("user_rotation");
    assertThatThrownBy(() -> decoder().decode(token(real))).isInstanceOf(BadJwtException.class);
  }
}
