package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.support.AuthTestBase;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;

/** The documentation, when switched on: complete, free of data and opening nothing else. */
@TestPropertySource(properties = "rewind.api-docs.enabled=true")
class ApiDocumentationTest extends AuthTestBase {

  @Test
  void theDescriptionIsPublicAndCoversTheApi() throws Exception {
    var result = mvc.perform(get("/v3/api-docs")).andExpect(status().isOk())
        .andExpect(jsonPath("$.info.title").value("Rewind API"))
        .andExpect(jsonPath("$.components.securitySchemes.sessionToken.scheme").value("bearer"))
        .andExpect(jsonPath("$.paths['/api/v1/organizations/{organizationId}/movements'].post.parameters[*].name", hasItem("Idempotency-Key")))
        .andExpect(jsonPath("$.paths['/api/v1/organizations/{organizationId}/inventory'].get.responses['403']").exists())
        .andExpect(jsonPath("$.paths['/api/v1/organizations/{organizationId}/incidents/{incidentRef}/recovery-approvals'].post").exists())
        .andReturn();
    Map<String, Object> paths = com.jayway.jsonpath.JsonPath.read(result.getResponse().getContentAsString(), "$.paths");
    assertThat(paths.keySet()).allMatch(p -> p.startsWith("/api/v1/")).hasSize(32);
    // The access object is proved by the server; it must never look like something a caller sends.
    assertThat(result.getResponse().getContentAsString()).doesNotContain("\"name\":\"access\"").doesNotContain("jdbc:").doesNotContain("password");
  }

  @Test
  void theViewerLoadsOnlyItsOwnFiles() throws Exception {
    mvc.perform(get("/swagger-ui/index.html")).andExpect(status().isOk())
        .andExpect(header().string("Content-Security-Policy", containsString("script-src 'self';")));
    mvc.perform(get("/swagger-ui.html")).andExpect(status().is3xxRedirection());
  }

  @Test
  void documentationOpensNothingElse() throws Exception {
    mvc.perform(post("/v3/api-docs")).andExpect(status().is4xxClientError());
    mvc.perform(get("/api/v1/me")).andExpect(status().isUnauthorized())
        .andExpect(header().string("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"));
    mvc.perform(get("/actuator/env")).andExpect(status().isUnauthorized());
  }
}
