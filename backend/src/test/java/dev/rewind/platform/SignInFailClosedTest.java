package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.support.TestIdp;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.NoSuchBeanDefinitionException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ApplicationContext;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.web.servlet.MockMvc;

/** Incomplete or unsafe sign-in configuration stops the application from starting instead of running with weaker checks. */
class SignInFailClosedTest {

  /** Command-line arguments have the highest precedence, so nothing in application.yml can mask the setting under test. */
  private static Throwable startupFailure(Map<String, Object> properties) {
    String[] args = properties.entrySet().stream().map(e -> "--" + e.getKey() + "=" + e.getValue()).toArray(String[]::new);
    return catchThrowable(() -> new SpringApplicationBuilder(dev.rewind.RewindApplication.class)
        .web(WebApplicationType.SERVLET).profiles("nodb").run(append(args, "--server.port=0")).close());
  }

  private static String[] append(String[] a, String extra) {
    String[] out = java.util.Arrays.copyOf(a, a.length + 1);
    out[a.length] = extra;
    return out;
  }

  private static Throwable catchThrowable(Runnable call) {
    try {
      call.run();
      return null;
    } catch (Throwable t) {
      return t;
    }
  }

  private static String rootMessage(Throwable t) {
    StringBuilder all = new StringBuilder();
    for (Throwable c = t; c != null; c = c.getCause()) all.append(c.getMessage()).append(" | ");
    return all.toString();
  }

  private static final String ISSUER = "https://tenant.example.com/";
  private static final String API = "https://rewind.example/api";
  private static final String CLIENT = "abcdefgh12345678abcdefgh12345678";

  @Test
  void enablingSignInWithoutAnIssuerStopsTheApplicationFromStarting() {
    Throwable failure = startupFailure(Map.of("rewind.auth.enabled", "true", "rewind.auth.audience", API, "rewind.auth.authorized-parties", CLIENT));
    assertThat(failure).isNotNull();
    assertThat(rootMessage(failure)).contains("rewind.auth.issuer is required");
  }

  @Test
  void enablingSignInWithoutAnAudienceStopsTheApplicationFromStarting() {
    Throwable failure = startupFailure(Map.of("rewind.auth.enabled", "true", "rewind.auth.issuer", ISSUER, "rewind.auth.authorized-parties", CLIENT));
    assertThat(failure).isNotNull();
    assertThat(rootMessage(failure)).contains("rewind.auth.audience is required");
  }

  @Test
  void enablingSignInWithoutAuthorizedApplicationsStopsTheApplicationFromStarting() {
    Throwable failure = startupFailure(Map.of("rewind.auth.enabled", "true", "rewind.auth.issuer", ISSUER, "rewind.auth.audience", API));
    assertThat(failure).isNotNull();
    assertThat(rootMessage(failure)).contains("authorized-parties");
  }

  @Test
  void anInsecureIssuerStopsTheApplicationFromStarting() {
    Throwable failure = startupFailure(Map.of("rewind.auth.enabled", "true", "rewind.auth.issuer", "http://tenant.example.com/",
        "rewind.auth.audience", API, "rewind.auth.authorized-parties", CLIENT));
    assertThat(failure).isNotNull();
    assertThat(rootMessage(failure)).contains("must use https");
  }

  @Test
  void aCompleteConfigurationStarts() {
    Throwable failure = startupFailure(Map.of("rewind.auth.enabled", "true", "rewind.auth.issuer", ISSUER,
        "rewind.auth.audience", API, "rewind.auth.authorized-parties", CLIENT));
    assertThat(failure).as("a valid configuration is the control that proves the failures above come from the settings").isNull();
  }
}
