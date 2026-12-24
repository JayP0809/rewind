package dev.rewind.access;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.support.AuthTestBase;
import dev.rewind.support.Concurrency;
import dev.rewind.support.TestIdp;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;

/** Safe first-use provisioning: a private empty workspace, never access to anyone else's. */
class AccountProvisioningTest extends AuthTestBase {

  @Autowired AccountService accounts;
  @Autowired AccessService access;

  private static AuthenticatedIdentity identity(String subject) {
    return new AuthenticatedIdentity(TestIdp.ISSUER, subject, null);
  }

  private long count(String table) {
    return jdbc.sql("select count(*) from " + table).query(Long.class).single();
  }

  @Test
  void readingMyAccountNeverCreatesOne() throws Exception {
    long users = count("app_user");
    long orgs = count("organization");
    getAs("/api/v1/me", TestIdp.token(TestIdp.newSubject()).build()).andExpect(status().isOk()).andExpect(jsonPath("$.accountExists").value(false))
        .andExpect(jsonPath("$.memberships").isEmpty());
    assertThat(count("app_user")).isEqualTo(users);
    assertThat(count("organization")).isEqualTo(orgs);
  }

  @Test
  void firstUseCreatesAnAccountAndOneEmptyPersonalWorkspaceWhereTheyAdminister() throws Exception {
    String token = TestIdp.token(TestIdp.newSubject()).build();
    postAs("/api/v1/me/account", token).andExpect(status().isCreated())
        .andExpect(jsonPath("$.accountExists").value(true))
        .andExpect(jsonPath("$.memberships.length()").value(1))
        .andExpect(jsonPath("$.memberships[0].role").value("administrator"))
        .andExpect(jsonPath("$.memberships[0].displayName").value("Personal workspace"));
    // Repeating the same call changes nothing.
    long orgs = count("organization");
    postAs("/api/v1/me/account", token).andExpect(status().isOk()).andExpect(jsonPath("$.memberships.length()").value(1));
    assertThat(count("organization")).isEqualTo(orgs);
  }

  @Test
  void theNewWorkspaceIsEmptyAndHoldsNoExistingBusinessData() {
    var created = accounts.provision(identity(TestIdp.newSubject()));
    UUID orgId = accounts.membershipsOf(created.account().id()).getFirst().organizationId();
    for (String table : List.of("facility", "zone", "product", "inventory_position", "inventory_event", "incident", "audit_event")) {
      assertThat(jdbc.sql("select count(*) from " + table + " where organization_id = ?").param(orgId).query(Long.class).single()).as(table).isZero();
    }
  }

  @Test
  void aNewAccountGetsNoAccessToAnyExistingOrganization() {
    var acme = newWarehouse();
    var created = accounts.provision(identity(TestIdp.newSubject()));
    assertThat(accounts.membershipsOf(created.account().id())).hasSize(1).noneMatch(m -> m.organizationId().equals(acme.organizationId()));
    assertThat(jdbc.sql("select count(*) from organization_membership where organization_id = ?").param(acme.organizationId()).query(Long.class).single()).isZero();
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> access.authorize(identity("nobody"), acme.organizationId(), Permission.INVENTORY_VIEW))
        .isInstanceOf(AccessDeniedException.class);
  }

  @Test
  void theClientCannotChooseTheRoleOrOrganization() throws Exception {
    var acme = newWarehouse();
    String token = TestIdp.token(TestIdp.newSubject()).build();
    mvc.perform(post("/api/v1/me/account").header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
            .content("{\"role\":\"administrator\",\"organizationId\":\"" + acme.organizationId() + "\",\"userId\":\"" + UUID.randomUUID() + "\"}")
            .param("role", "administrator").param("organizationId", acme.organizationId().toString()))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.memberships.length()").value(1))
        .andExpect(jsonPath("$.memberships[0].organizationId").value(org.hamcrest.Matchers.not(acme.organizationId().toString())));
    assertThat(jdbc.sql("select count(*) from organization_membership where organization_id = ?").param(acme.organizationId()).query(Long.class).single()).isZero();
  }

  @Test
  void concurrentFirstRequestsCreateExactlyOneAccountAndWorkspace() throws Exception {
    AuthenticatedIdentity same = identity(TestIdp.newSubject());
    long orgsBefore = count("personal_organization");
    List<Callable<Boolean>> tasks = java.util.stream.IntStream.range(0, 8).<Callable<Boolean>>mapToObj(i -> () -> accounts.provision(same).created()).toList();
    var results = Concurrency.race(tasks);
    assertThat(results).allMatch(Concurrency.Result::ok);
    assertThat(results.stream().filter(r -> r.value()).count()).isEqualTo(1);
    assertThat(count("personal_organization")).isEqualTo(orgsBefore + 1);
  }

  @Test
  void identityIsTheIssuerAndSubjectNotTheEmailAddress() {
    String subject = TestIdp.newSubject();
    var first = accounts.provision(new AuthenticatedIdentity(TestIdp.ISSUER, subject, "same@example.test"));
    // Another subject claiming the same email is a different person with a different account.
    var impostor = accounts.provision(new AuthenticatedIdentity(TestIdp.ISSUER, TestIdp.newSubject(), "same@example.test"));
    assertThat(impostor.account().id()).isNotEqualTo(first.account().id());
    // The same subject with a changed email is still the same account.
    var again = accounts.provision(new AuthenticatedIdentity(TestIdp.ISSUER, subject, "changed@example.test"));
    assertThat(again.created()).isFalse();
    assertThat(again.account().id()).isEqualTo(first.account().id());
    assertThat(jdbc.sql("select email from external_identity where issuer = ? and subject = ?").params(TestIdp.ISSUER, subject).query(String.class).single())
        .isEqualTo("changed@example.test");
    // The same subject at another issuer (for example a different Clerk instance) is another person.
    var otherIssuer = accounts.provision(new AuthenticatedIdentity("https://other.example", subject, null));
    assertThat(otherIssuer.account().id()).isNotEqualTo(first.account().id());
  }

  @Test
  void twoPeopleNeverSeeEachOthersWorkspace() throws Exception {
    String a = TestIdp.token(TestIdp.newSubject()).build();
    String b = TestIdp.token(TestIdp.newSubject()).build();
    postAs("/api/v1/me/account", a).andExpect(status().isCreated());
    postAs("/api/v1/me/account", b).andExpect(status().isCreated());
    String orgA = jdbc.sql("select organization_id::text from personal_organization order by created_at desc offset 1 limit 1").query(String.class).single();
    String orgB = jdbc.sql("select organization_id::text from personal_organization order by created_at desc limit 1").query(String.class).single();
    getAs("/api/v1/organizations/" + orgB + "/access", b).andExpect(status().isOk()).andExpect(jsonPath("$.role").value("administrator"));
    getAs("/api/v1/organizations/" + orgA + "/access", b).andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ACCESS_DENIED"));
    // A workspace that exists and one that does not look the same.
    String forbidden = getAs("/api/v1/organizations/" + orgA + "/access", b).andReturn().getResponse().getContentAsString().replaceAll("\"(timestamp|path)\":\"[^\"]*\",?", "");
    String missing = getAs("/api/v1/organizations/" + UUID.randomUUID() + "/access", b).andReturn().getResponse().getContentAsString().replaceAll("\"(timestamp|path)\":\"[^\"]*\",?", "");
    assertThat(forbidden).isEqualTo(missing);
  }

  @Test
  void aMalformedOrganizationIdIsABadRequestNotAServerError() throws Exception {
    getAs("/api/v1/organizations/not-a-uuid/access", TestIdp.token(TestIdp.newSubject()).build()).andExpect(status().isBadRequest());
  }
}
