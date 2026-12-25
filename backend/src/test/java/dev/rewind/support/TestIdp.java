package dev.rewind.support;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.PlainJWT;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * A stand-in identity provider for automated tests. It signs real RS256 tokens with a freshly
 * generated key and publishes the public key at a local key-set URL, exactly the way Auth0 does,
 * so the backend's real decoder (key fetch, key selection by {@code kid}, signature, issuer,
 * expiry and authorized-party checks) is exercised. It is not Auth0: nothing here proves that a
 * live Auth0 tenant or Google sign-in works.
 */
public final class TestIdp {

  public static final String ISSUER = "https://idp.rewind-test.example";
  public static final String AUDIENCE = "https://rewind-test.example/api";
  public static final String CLIENT = "rewindTestApplication0000000000";

  private static RSAKey published;
  private static RSAKey unpublished;
  private static HttpServer server;
  private static String jwksUri;

  private TestIdp() {}

  public static synchronized String start() {
    if (server != null) return jwksUri;
    try {
      published = new RSAKeyGenerator(2048).keyID("test-key-1").generate();
      unpublished = new RSAKeyGenerator(2048).keyID("test-key-1").generate();
      server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
      server.createContext("/.well-known/jwks.json", exchange -> {
        byte[] body = new JWKSet(published.toPublicJWK()).toString().getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(200, body.length);
        exchange.getResponseBody().write(body);
        exchange.close();
      });
      server.start();
      jwksUri = "http://127.0.0.1:" + server.getAddress().getPort() + "/.well-known/jwks.json";
      return jwksUri;
    } catch (IOException | JOSEException e) {
      throw new IllegalStateException("Could not start the test identity provider", e);
    }
  }

  public static Token token(String subject) {
    start();
    return new Token(subject);
  }

  /** A fresh, unique subject, so tests never share an account by accident. */
  public static String newSubject() {
    return "user_" + UUID.randomUUID().toString().replace("-", "");
  }

  /** Builds one token; every default is valid, each method breaks exactly one thing. */
  public static final class Token {
    private final Map<String, Object> claims = new LinkedHashMap<>();
    private RSAKey signingKey = published;
    private String kid = "test-key-1";
    private JWSAlgorithm algorithm = JWSAlgorithm.RS256;

    private Token(String subject) {
      Instant now = Instant.now();
      claims.put("iss", ISSUER);
      claims.put("sub", subject);
      claims.put("azp", CLIENT);
      claims.put("aud", AUDIENCE);
      claims.put("iat", Date.from(now.minusSeconds(1)));
      claims.put("nbf", Date.from(now.minusSeconds(1)));
      claims.put("exp", Date.from(now.plusSeconds(60)));
      claims.put("sid", "sess_" + UUID.randomUUID());
    }

    public Token claim(String name, Object value) {
      claims.put(name, value);
      return this;
    }

    public Token without(String name) {
      claims.remove(name);
      return this;
    }

    public Token issuer(String issuer) {
      return claim("iss", issuer);
    }

    public Token authorizedParty(String client) {
      return claim("azp", client);
    }

    public Token audience(Object audience) {
      return claim("aud", audience);
    }

    public Token expiredSecondsAgo(long seconds) {
      Instant now = Instant.now();
      claim("iat", Date.from(now.minusSeconds(seconds + 60)));
      claim("nbf", Date.from(now.minusSeconds(seconds + 60)));
      return claim("exp", Date.from(now.minusSeconds(seconds)));
    }

    public Token notValidUntilSecondsFromNow(long seconds) {
      Instant now = Instant.now();
      claim("nbf", Date.from(now.plusSeconds(seconds)));
      return claim("exp", Date.from(now.plusSeconds(seconds + 60)));
    }

    public Token lifetimeSeconds(long seconds) {
      Instant now = Instant.now();
      claim("iat", Date.from(now.minusSeconds(1)));
      return claim("exp", Date.from(now.plusSeconds(seconds)));
    }

    /** Signed by a different key that the identity provider never published, under the published key id. */
    public Token signedByAnotherKey() {
      signingKey = unpublished;
      return this;
    }

    public Token keyId(String keyId) {
      kid = keyId;
      return this;
    }

    public String build() {
      try {
        JWTClaimsSet.Builder set = new JWTClaimsSet.Builder();
        claims.forEach(set::claim);
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(algorithm).keyID(kid).build(), set.build());
        jwt.sign(new RSASSASigner(signingKey));
        return jwt.serialize();
      } catch (JOSEException e) {
        throw new IllegalStateException(e);
      }
    }

    /** An unsigned token ({@code alg: none}) carrying these claims. */
    public String buildUnsigned() {
      JWTClaimsSet.Builder set = new JWTClaimsSet.Builder();
      claims.forEach(set::claim);
      return new PlainJWT(set.build()).serialize();
    }

    /** The classic key-confusion attempt: an HMAC token whose secret is the published public key material. */
    public String buildHmacWithPublicKeyAsSecret() {
      try {
        JWTClaimsSet.Builder set = new JWTClaimsSet.Builder();
        claims.forEach(set::claim);
        SignedJWT jwt = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.HS256).keyID(kid).build(), set.build());
        jwt.sign(new MACSigner(published.toPublicJWK().getModulus().decode()));
        return jwt.serialize();
      } catch (JOSEException e) {
        throw new IllegalStateException(e);
      }
    }
  }
}
