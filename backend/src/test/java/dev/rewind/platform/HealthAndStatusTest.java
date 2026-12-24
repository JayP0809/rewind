package dev.rewind.platform;

import static org.hamcrest.Matchers.matchesPattern;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

/** Public health and status endpoints answer without revealing internals. */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("nodb")
class HealthAndStatusTest {

  @Autowired MockMvc mvc;

  @Test
  void healthReportsOnlyAStatus() throws Exception {
    mvc.perform(get("/actuator/health"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("UP"))
        .andExpect(jsonPath("$.components").doesNotExist())
        .andExpect(jsonPath("$.details").doesNotExist());
  }

  @Test
  void livenessAndReadinessProbesAreAvailable() throws Exception {
    mvc.perform(get("/actuator/health/liveness")).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("UP"));
    mvc.perform(get("/actuator/health/readiness")).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("UP"));
  }

  @Test
  void statusDescribesTheServiceOnly() throws Exception {
    mvc.perform(get("/api/v1/status"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.service").value("rewind-backend"))
        .andExpect(jsonPath("$.apiVersion").value("v1"))
        .andExpect(jsonPath("$.stage").value("9.4B-api"))
        .andExpect(jsonPath("$.time", matchesPattern("\\d{4}-\\d{2}-\\d{2}T.*")))
        .andExpect(jsonPath("$.database").doesNotExist())
        .andExpect(header().string("X-Content-Type-Options", "nosniff"))
        .andExpect(header().string("X-Frame-Options", "DENY"))
        .andExpect(header().string("Referrer-Policy", "no-referrer"))
        .andExpect(header().string("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"))
        .andExpect(header().string("Cache-Control", org.hamcrest.Matchers.containsString("no-store")));
  }
}
