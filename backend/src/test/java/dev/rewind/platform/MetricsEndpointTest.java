package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

/** Metrics are readable with the configured scrape token and by nobody else. */
@SpringBootTest(properties = {"rewind.metrics.scrape-token=" + MetricsEndpointTest.TOKEN, "management.prometheus.metrics.export.enabled=true"})
@AutoConfigureMockMvc
@ActiveProfiles("nodb")
class MetricsEndpointTest {

  static final String TOKEN = "test-only-scrape-token-0123456789abcdef";

  @Autowired MockMvc mvc;

  @Test
  void onlyTheExactTokenCanReadThem() throws Exception {
    mvc.perform(get("/actuator/prometheus")).andExpect(status().isUnauthorized());
    mvc.perform(get("/actuator/prometheus").header("Authorization", "Bearer " + TOKEN + "x")).andExpect(status().isUnauthorized());
    mvc.perform(get("/actuator/prometheus").header("Authorization", TOKEN)).andExpect(status().isUnauthorized());
    mvc.perform(post("/actuator/prometheus").header("Authorization", "Bearer " + TOKEN)).andExpect(status().isUnauthorized());
    String body = mvc.perform(get("/actuator/prometheus").header("Authorization", "Bearer " + TOKEN))
        .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    assertThat(body).contains("jvm_memory_used_bytes");
  }

  @Test
  void theScrapeTokenOpensNothingElse() throws Exception {
    mvc.perform(get("/actuator/env").header("Authorization", "Bearer " + TOKEN)).andExpect(status().isUnauthorized());
    mvc.perform(get("/api/v1/me").header("Authorization", "Bearer " + TOKEN)).andExpect(status().isUnauthorized());
  }
}
