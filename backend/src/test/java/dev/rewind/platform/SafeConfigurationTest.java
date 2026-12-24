package dev.rewind.platform;

import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

/** Everything not explicitly public is refused, sensitive Actuator endpoints are closed, errors leak nothing. */
@SpringBootTest(properties = "rewind.cors.allowed-origins=http://localhost:3001")
@AutoConfigureMockMvc
@ActiveProfiles("nodb")
class SafeConfigurationTest {

  @Autowired MockMvc mvc;

  @ParameterizedTest
  @ValueSource(strings = {"/actuator", "/actuator/env", "/actuator/beans", "/actuator/configprops", "/actuator/heapdump", "/actuator/threaddump", "/actuator/mappings", "/actuator/flyway", "/actuator/metrics", "/actuator/loggers", "/actuator/shutdown", "/actuator/prometheus"})
  void sensitiveActuatorEndpointsAreClosed(String path) throws Exception {
    mvc.perform(get(path)).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"));
  }

  @Test
  void mutationsAreRefusedBeforeAuthenticationExists() throws Exception {
    mvc.perform(post("/api/v1/status").contentType(MediaType.APPLICATION_JSON).content("{}"))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.status").value(401))
        .andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"))
        .andExpect(jsonPath("$.path").value("/api/v1/status"));
    mvc.perform(delete("/api/v1/organizations/acme")).andExpect(status().isUnauthorized());
    mvc.perform(post("/actuator/shutdown")).andExpect(status().isUnauthorized());
  }

  @Test
  void unknownPathsAreDeniedWithTheApiErrorFormatAndNoInternals() throws Exception {
    mvc.perform(get("/api/v1/does-not-exist"))
        .andExpect(status().isUnauthorized())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"))
        .andExpect(jsonPath("$.trace").doesNotExist())
        .andExpect(jsonPath("$.exception").doesNotExist())
        .andExpect(content().string(not(org.hamcrest.Matchers.containsString("springframework"))));
  }

  @Test
  void noSessionCookieIsEverIssued() throws Exception {
    mvc.perform(get("/api/v1/status")).andExpect(header().doesNotExist("Set-Cookie"));
    mvc.perform(get("/api/v1/nothing")).andExpect(header().doesNotExist("Set-Cookie"));
  }

  @Test
  void corsAllowsOnlyTheConfiguredOriginAndOnlyReads() throws Exception {
    mvc.perform(get("/api/v1/status").header("Origin", "http://localhost:3001"))
        .andExpect(status().isOk())
        .andExpect(header().string("Access-Control-Allow-Origin", "http://localhost:3001"));
    mvc.perform(get("/api/v1/status").header("Origin", "https://evil.example"))
        .andExpect(status().isForbidden())
        .andExpect(header().doesNotExist("Access-Control-Allow-Origin"));
    mvc.perform(options("/api/v1/status").header("Origin", "http://localhost:3001").header("Access-Control-Request-Method", "POST"))
        .andExpect(status().isForbidden());
  }
}
