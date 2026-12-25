package dev.rewind.access;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.support.AuthTestBase;
import dev.rewind.support.TestIdp;
import java.util.Date;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.test.web.servlet.MvcResult;

/**
 * The backend verifies every token itself: signature against the published keys, issuer,
 * audience, expiry, authorized application, subject and lifetime. Tokens are real RS256 JWTs signed by a test
 * identity provider; the decoder, key fetch and validators are the production ones.
 */
class TokenVerificationTest extends AuthTestBase {

  private static String subject() {
    return TestIdp.newSubject();
  }

  @Test
  void aValidSignedTokenIsAccepted() throws Exception {
    getAs("/api/v1/me", TestIdp.token(subject()).build())
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accountExists").value(false));
  }

  @Test
  void anAccessTokenMayNameOtherAudiencesBesideThisApi() throws Exception {
    // Auth0 adds its own user information address to the list when a person signs in.
    String token = TestIdp.token(subject()).audience(java.util.List.of(TestIdp.AUDIENCE, TestIdp.ISSUER + "/userinfo")).build();
    getAs("/api/v1/me", token).andExpect(status().isOk());
  }

  @Test
  void aRequestWithNoCredentialsIsRefusedAsNeedingSignIn() throws Exception {
    mvc.perform(get("/api/v1/me"))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"))
        .andExpect(header().string("WWW-Authenticate", "Bearer"));
    mvc.perform(post("/api/v1/me/account")).andExpect(status().isUnauthorized());
  }

  static Stream<Arguments> rejectedTokens() {
    return Stream.of(
        Arguments.of("signed by a key the provider never published", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).signedByAnotherKey().build()),
        Arguments.of("unknown key id", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).keyId("not-a-published-key").build()),
        Arguments.of("expired", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).expiredSecondsAgo(300).build()),
        Arguments.of("not valid yet", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).notValidUntilSecondsFromNow(300).build()),
        Arguments.of("wrong issuer", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).issuer("https://evil.example").build()),
        Arguments.of("missing issuer", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).without("iss").build()),
        Arguments.of("authorized party is another application", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).authorizedParty("someOtherApplication000000000000").build()),
        Arguments.of("for another API", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).audience("https://other-api.example").build()),
        Arguments.of("an ID token, whose audience is the application", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).audience(TestIdp.CLIENT).build()),
        Arguments.of("no audience", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).without("aud").build()),
        Arguments.of("a machine's own token", (java.util.function.Supplier<String>) () -> TestIdp.token(TestIdp.CLIENT + "@clients").claim("gty", "client-credentials").build()),
        Arguments.of("impersonation", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).claim("act", java.util.Map.of("sub", "someone")).build()),
        Arguments.of("authorized party missing", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).without("azp").build()),
        Arguments.of("no expiry", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).without("exp").build()),
        Arguments.of("no issue time", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).without("iat").build()),
        Arguments.of("no subject", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).without("sub").build()),
        Arguments.of("blank subject", (java.util.function.Supplier<String>) () -> TestIdp.token(" ").build()),
        Arguments.of("lives for a day", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).lifetimeSeconds(86_400).build()),
        Arguments.of("issued in the future", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).claim("iat", new Date(System.currentTimeMillis() + 3_600_000)).claim("exp", new Date(System.currentTimeMillis() + 3_660_000)).build()),
        Arguments.of("unsigned (alg none)", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).buildUnsigned()),
        Arguments.of("HMAC with the public key as the secret", (java.util.function.Supplier<String>) () -> TestIdp.token(subject()).buildHmacWithPublicKeyAsSecret()),
        Arguments.of("random text", (java.util.function.Supplier<String>) () -> "not-a-token"),
        Arguments.of("three dotted segments of nonsense", (java.util.function.Supplier<String>) () -> "aaaa.bbbb.cccc"),
        Arguments.of("empty", (java.util.function.Supplier<String>) () -> ""));
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("rejectedTokens")
  void aBadTokenIsRefusedWithoutSayingWhy(String name, java.util.function.Supplier<String> token) throws Exception {
    String value = token.get();
    var request = value.isEmpty() ? get("/api/v1/me").header("Authorization", "Bearer ") : get("/api/v1/me").header("Authorization", "Bearer " + value);
    MvcResult result = mvc.perform(request).andExpect(status().isUnauthorized()).andReturn();
    String body = result.getResponse().getContentAsString();
    assertThat(body).doesNotContain("signature", "expired", "issuer", "azp", "audience", "kid", "Jwt", "springframework", "nimbus");
    assertThat(result.getResponse().getContentAsString()).containsPattern("\"code\":\"(INVALID_TOKEN|AUTHENTICATION_REQUIRED)\"");
  }

  @Test
  void aBadTokenNeverCreatesAnything() throws Exception {
    long users = jdbc.sql("select count(*) from app_user").query(Long.class).single();
    postAs("/api/v1/me/account", TestIdp.token(subject()).signedByAnotherKey().build()).andExpect(status().isUnauthorized());
    postAs("/api/v1/me/account", TestIdp.token(subject()).expiredSecondsAgo(120).build()).andExpect(status().isUnauthorized());
    assertThat(jdbc.sql("select count(*) from app_user").query(Long.class).single()).isEqualTo(users);
  }

  @Test
  void otherAuthenticationSchemesAreNotAccepted() throws Exception {
    String token = TestIdp.token(subject()).build();
    mvc.perform(get("/api/v1/me").header("Authorization", "Basic " + token)).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/me").param("access_token", token)).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/me").header("X-User-Id", "someone").header("X-Organization-Id", "acme").header("X-Role", "administrator")).andExpect(status().isUnauthorized());
  }

  @Test
  void aStrayOrInvalidTokenNeverAffectsThePublicEndpoints() throws Exception {
    mvc.perform(get("/api/v1/status").header("Authorization", "Bearer garbage")).andExpect(status().isOk());
    mvc.perform(get("/actuator/health/readiness").header("Authorization", "Bearer garbage")).andExpect(status().isOk());
  }

  @Test
  void aValidTokenDoesNotOpenAnyOtherEndpoint() throws Exception {
    // Tokens are read only on the account and organization paths, so elsewhere the request is anonymous and denied.
    String token = TestIdp.token(subject()).build();
    getAs("/api/v1/inventory", token).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"));
    getAs("/actuator/env", token).andExpect(status().isUnauthorized());
    postAs("/api/v1/recoveries", token).andExpect(status().isUnauthorized());
    // A signed-in path has no handler for a method it does not support, and other methods are refused outright.
    postAs("/api/v1/me", token).andExpect(status().isMethodNotAllowed());
    mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/v1/me").header("Authorization", "Bearer " + token))
        .andExpect(status().isUnauthorized());
  }

  @Test
  void noSessionCookieIsIssuedForASignedInRequest() throws Exception {
    var result = getAs("/api/v1/me", TestIdp.token(subject()).build()).andExpect(status().isOk()).andReturn();
    assertThat(result.getResponse().getHeaders("Set-Cookie")).isEmpty();
  }
}
