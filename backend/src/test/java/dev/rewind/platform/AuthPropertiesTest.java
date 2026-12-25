package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.platform.security.AuthProperties;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AuthPropertiesTest {

  private static final String API = "https://rewind.example/api";
  private static final List<String> CLIENTS = List.of("abcdefgh12345678abcdefgh12345678");

  @Test
  void signInIsOffByDefaultAndNeedsNothing() {
    assertThat(new AuthProperties(false, null, null, null, null).enabled()).isFalse();
    assertThat(AuthProperties.disabled().enabled()).isFalse();
  }

  @Test
  void aCompleteConfigurationDefaultsTheKeyLocationFromTheIssuer() {
    var p = new AuthProperties(true, "https://tenant.example.com", null, API, CLIENTS);
    assertThat(p.jwksUri()).isEqualTo("https://tenant.example.com/.well-known/jwks.json");
  }

  @ParameterizedTest
  @ValueSource(strings = {"", "  ", "http://tenant.example.com", "tenant.example.com", "https://user:pw@tenant.example.com", "https://tenant.example.com?x=1", "ftp://tenant.example.com"})
  void anUnsafeIssuerIsRefused(String issuer) {
    assertThatThrownBy(() -> new AuthProperties(true, issuer, null, API, CLIENTS)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void keyLocationsMustBeHttpsExceptLoopbackForLocalWork() {
    assertThatThrownBy(() -> new AuthProperties(true, "https://tenant.example.com", "http://keys.example.com/jwks", API, CLIENTS)).hasMessageContaining("https");
    assertThat(new AuthProperties(true, "https://tenant.example.com", "http://127.0.0.1:9000/jwks", API, CLIENTS).jwksUri()).startsWith("http://127.0.0.1");
    assertThat(new AuthProperties(true, "https://tenant.example.com", "https://keys.example.com/jwks", API, CLIENTS).jwksUri()).startsWith("https://keys");
  }

  @Test
  void anIssuerEndingInASlashIsKeptAsWrittenAndItsKeyLocationHasOneSlash() {
    var p = new AuthProperties(true, "https://tenant.example.com/", null, API, CLIENTS);
    assertThat(p.issuer()).isEqualTo("https://tenant.example.com/");
    assertThat(p.jwksUri()).isEqualTo("https://tenant.example.com/.well-known/jwks.json");
  }

  @ParameterizedTest
  @ValueSource(strings = {"*", "https://rewind.example", "rewind.example", "javascript:alert(1)", "short", "two words here"})
  void authorizedApplicationsMustBeClientIds(String party) {
    assertThatThrownBy(() -> new AuthProperties(true, "https://tenant.example.com", null, API, List.of(party))).hasMessageContaining("authorized-parties");
  }

  @Test
  void anAudienceAndAtLeastOneApplicationAreRequired() {
    for (String audience : new String[] {null, "", " ", "two words"}) {
      assertThatThrownBy(() -> new AuthProperties(true, "https://tenant.example.com", null, audience, CLIENTS)).hasMessageContaining("audience");
    }
    assertThatThrownBy(() -> new AuthProperties(true, "https://tenant.example.com", null, API, List.of())).hasMessageContaining("authorized-parties");
    assertThatThrownBy(() -> new AuthProperties(true, "https://tenant.example.com", null, API, null)).hasMessageContaining("authorized-parties");
  }

  @Test
  void theConfigurationNeverPrintsMoreThanItsIssuer() {
    assertThat(new AuthProperties(true, "https://tenant.example.com", "https://keys.example.org/j", API, CLIENTS).toString()).doesNotContain("keys.example.org");
  }
}
