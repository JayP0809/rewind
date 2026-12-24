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

/** Fail closed: without sign-in configuration nothing reads a token, whatever it looks like. There is no development bypass. */
@org.springframework.boot.test.context.SpringBootTest
@org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
@org.springframework.test.context.ActiveProfiles("nodb")
class SignInDisabledTest {


  @Autowired MockMvc mvc;
  @Autowired ApplicationContext context;

  @Test
  void noTokenDecoderExistsAndNoIdentityEndpointIsRegistered() {
    assertThatThrownBy(() -> context.getBean(JwtDecoder.class)).isInstanceOf(NoSuchBeanDefinitionException.class);
    assertThat(context.getBeanNamesForType(dev.rewind.platform.security.AuthProperties.class)).hasSize(1);
    assertThat(context.getBean(dev.rewind.platform.security.AuthProperties.class).enabled()).isFalse();
  }

  @Test
  void aPerfectlyValidTokenIsStillRefusedBecauseNothingIsConfiguredToTrustIt() throws Exception {
    String token = TestIdp.token("user_abc").build();
    mvc.perform(get("/api/v1/me").header("Authorization", "Bearer " + token))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"))
        .andExpect(header().doesNotExist("WWW-Authenticate"));
    mvc.perform(post("/api/v1/me/account").header("Authorization", "Bearer " + token)).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/organizations/" + java.util.UUID.randomUUID() + "/access").header("Authorization", "Bearer " + token)).andExpect(status().isUnauthorized());
  }

  @Test
  void headersAndParametersThatNameAnIdentityAreIgnored() throws Exception {
    mvc.perform(get("/api/v1/me").header("X-User-Id", "admin").header("X-Debug-Auth", "true").param("user", "admin").param("debug", "true"))
        .andExpect(status().isUnauthorized());
  }

  @Test
  void publicEndpointsStillWork() throws Exception {
    mvc.perform(get("/api/v1/status")).andExpect(status().isOk());
    mvc.perform(get("/actuator/health")).andExpect(status().isOk());
  }
}
