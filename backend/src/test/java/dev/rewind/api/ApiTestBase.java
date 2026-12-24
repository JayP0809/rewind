package dev.rewind.api;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.jayway.jsonpath.JsonPath;
import dev.rewind.access.AccountService;
import dev.rewind.access.AuthenticatedIdentity;
import dev.rewind.access.Role;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.AuthTestBase;
import dev.rewind.support.TestIdp;
import java.sql.SQLException;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/** People with real tokens, roles and workspaces, calling the API through the whole security chain. */
abstract class ApiTestBase extends AuthTestBase {

  @Autowired AccountService accounts;

  /** A signed-in person. Tokens are minted per request because they live about a minute. */
  record Person(String subject, UUID userId, UUID personalWorkspace) {
    String token() {
      return TestIdp.token(subject).build();
    }
  }

  Person person() {
    String subject = TestIdp.newSubject();
    var provisioned = accounts.provision(new AuthenticatedIdentity(TestIdp.ISSUER, subject, null));
    UUID personal = jdbc.sql("select organization_id from personal_organization where user_id = ?").param(provisioned.account().id())
        .query(UUID.class).single();
    return new Person(subject, provisioned.account().id(), personal);
  }

  /** Gives an existing person a role in a workspace (there is deliberately no API for this yet). */
  Person join(Person p, UUID organization, Role role) {
    try {
      asOwner("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + organization + "', '"
          + p.userId() + "', '" + role.dbValue() + "')");
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
    return p;
  }

  Person member(OrganizationContext org, Role role) {
    return join(person(), org.organizationId(), role);
  }

  static String path(OrganizationContext org, String rest) {
    return path(org.organizationId(), rest);
  }

  static String path(UUID organization, String rest) {
    return "/api/v1/organizations/" + organization + rest;
  }

  ResultActions read(Person p, String url) throws Exception {
    return mvc.perform(get(url).header("Authorization", "Bearer " + p.token()));
  }

  ResultActions send(Person p, String url, String key, String json) throws Exception {
    MockHttpServletRequestBuilder request = post(url).header("Authorization", "Bearer " + p.token());
    if (key != null) request.header("Idempotency-Key", key);
    if (json != null) request.contentType("application/json").content(json);
    return mvc.perform(request);
  }

  static String key() {
    return "test-" + UUID.randomUUID();
  }

  static <T> T value(MvcResult result, String jsonPath) throws Exception {
    return JsonPath.read(result.getResponse().getContentAsString(), jsonPath);
  }

  /** A movement request body against the Dallas beams. */
  static String movement(String transactionId, String type, int quantity, long expectedVersion) {
    return """
        {"transactionId":"%s","type":"%s","facility":"rtm","zone":"STO-B","sku":"SKU-20193","quantity":%d,"documentRef":"DOC-%s","expectedPositionVersion":%d}"""
        .formatted(transactionId, type, quantity, transactionId, expectedVersion);
  }

  static String approval(MvcResult preview, boolean acknowledge) throws Exception {
    return """
        {"previewId":"%s","planDigest":"%s","acknowledgeMissingEvidence":%s}"""
        .formatted(ApiTestBase.<String>value(preview, "$.previewId"), ApiTestBase.<String>value(preview, "$.planDigest"), acknowledge);
  }

  /** The beams' current version (the sequence of their latest event). */
  long beamsVersion(Person p, OrganizationContext org) throws Exception {
    MvcResult result = read(p, path(org, "/inventory?zone=STO-B&sku=SKU-20193")).andReturn();
    return ((Number) value(result, "$.items[0].version")).longValue();
  }
}
