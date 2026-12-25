package dev.rewind.support;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

/** Real PostgreSQL plus sign-in enabled against the local test identity provider. */
public abstract class AuthTestBase extends PostgresTestBase {

  @DynamicPropertySource
  static void signIn(DynamicPropertyRegistry registry) {
    registry.add("rewind.auth.enabled", () -> "true");
    registry.add("rewind.auth.issuer", () -> TestIdp.ISSUER);
    registry.add("rewind.auth.jwks-uri", TestIdp::start);
    registry.add("rewind.auth.audience", () -> TestIdp.AUDIENCE);
    registry.add("rewind.auth.authorized-parties", () -> TestIdp.CLIENT);
  }

  @Autowired protected MockMvc mvc;

  protected ResultActions getAs(String path, String token) throws Exception {
    return mvc.perform(get(path).header("Authorization", "Bearer " + token));
  }

  protected ResultActions postAs(String path, String token) throws Exception {
    return mvc.perform(post(path).header("Authorization", "Bearer " + token));
  }
}
