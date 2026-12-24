package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.platform.security.AuthProperties;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AuthPropertiesTest {

  private static final List<String> ORIGINS = List.of("https://rewind.example");

  @Test
  void signInIsOffByDefaultAndNeedsNothing() {
    assertThat(new AuthProperties(false, null, null, null).enabled()).isFalse();
    assertThat(AuthProperties.disabled().enabled()).isFalse();
  }

  @Test
  void aCompleteConfigurationDefaultsTheKeyLocationFromTheIssuer() {
    var p = new AuthProperties(true, "https://clerk.example.com", null, ORIGINS);
    assertThat(p.jwksUri()).isEqualTo("https://clerk.example.com/.well-known/jwks.json");
  }

  @ParameterizedTest
  @ValueSource(strings = {"", "  ", "http://clerk.example.com", "clerk.example.com", "https://clerk.example.com/", "https://user:pw@clerk.example.com", "https://clerk.example.com?x=1", "ftp://clerk.example.com"})
  void anUnsafeIssuerIsRefused(String issuer) {
    assertThatThrownBy(() -> new AuthProperties(true, issuer, null, ORIGINS)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void keyLocationsMustBeHttpsExceptLoopbackForLocalWork() {
    assertThatThrownBy(() -> new AuthProperties(true, "https://clerk.example.com", "http://keys.example.com/jwks", ORIGINS)).hasMessageContaining("https");
    assertThat(new AuthProperties(true, "https://clerk.example.com", "http://127.0.0.1:9000/jwks", ORIGINS).jwksUri()).startsWith("http://127.0.0.1");
    assertThat(new AuthProperties(true, "https://clerk.example.com", "https://keys.example.com/jwks", ORIGINS).jwksUri()).startsWith("https://keys");
  }

  @ParameterizedTest
  @ValueSource(strings = {"*", "https://*.example.com", "https://rewind.example/path", "rewind.example", "javascript:alert(1)", "https://rewind.example/"})
  void authorizedOriginsMustBeExactOrigins(String origin) {
    assertThatThrownBy(() -> new AuthProperties(true, "https://clerk.example.com", null, List.of(origin))).hasMessageContaining("authorized-parties");
  }

  @Test
  void atLeastOneAuthorizedOriginIsRequired() {
    assertThatThrownBy(() -> new AuthProperties(true, "https://clerk.example.com", null, List.of())).hasMessageContaining("authorized-parties");
    assertThatThrownBy(() -> new AuthProperties(true, "https://clerk.example.com", null, null)).hasMessageContaining("authorized-parties");
  }

  @Test
  void theConfigurationNeverPrintsMoreThanItsIssuer() {
    assertThat(new AuthProperties(true, "https://clerk.example.com", "https://keys.example.org/j", ORIGINS).toString()).doesNotContain("keys.example.org");
  }
}
