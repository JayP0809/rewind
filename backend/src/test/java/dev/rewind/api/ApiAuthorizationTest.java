package dev.rewind.api;

import static dev.rewind.access.Permission.AUDIT_VIEW;
import static dev.rewind.access.Permission.INVENTORY_OPERATE;
import static dev.rewind.access.Permission.INVENTORY_VIEW;
import static dev.rewind.access.Permission.RECOVERY_APPROVE;
import static dev.rewind.access.Permission.RECOVERY_PREVIEW;
import static dev.rewind.access.Permission.SECURITY_MANAGE;
import static dev.rewind.access.Permission.WORKSPACE_SETUP;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.Permission;
import dev.rewind.access.RequiresPermission;
import dev.rewind.access.Role;
import dev.rewind.organization.OrganizationContext;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/** Who can call what: every workspace route, every role, and every way of reaching another workspace. */
class ApiAuthorizationTest extends ApiTestBase {

  @Autowired
  @Qualifier("requestMappingHandlerMapping")
  RequestMappingHandlerMapping mappings;

  /** One route: its template, a concrete example of it, and the permission it needs. */
  private record Route(String method, String template, String example, Permission permission, String body) {}

  private static final String POSITION = "facility=rtm&zone=STO-B&sku=SKU-20193";

  private static final List<Route> ROUTES = List.of(
      reading("/access", INVENTORY_VIEW),
      reading("/facilities", INVENTORY_VIEW),
      new Route("GET", "/facilities/{facilityCode}", "/facilities/rtm", INVENTORY_VIEW, null),
      reading("/products", INVENTORY_VIEW),
      new Route("GET", "/products/{sku}", "/products/SKU-20193", INVENTORY_VIEW, null),
      reading("/inventory", INVENTORY_VIEW),
      reading("/inventory/history", INVENTORY_VIEW),
      new Route("GET", "/inventory/retrospective", "/inventory/retrospective?" + POSITION, INVENTORY_VIEW, null),
      reading("/physical-counts", INVENTORY_VIEW),
      reading("/transactions", INVENTORY_VIEW),
      new Route("GET", "/transactions/{transactionId}", "/transactions/TX-88213", INVENTORY_VIEW, null),
      reading("/incidents", INVENTORY_VIEW),
      new Route("GET", "/incidents/{incidentRef}", "/incidents/INC-4471", INVENTORY_VIEW, null),
      reading("/duplicate-candidates", INVENTORY_VIEW),
      new Route("GET", "/incidents/{incidentRef}/recovery-assessment", "/incidents/INC-4471/recovery-assessment", INVENTORY_VIEW, null),
      new Route("GET", "/incidents/{incidentRef}/recovery-verification", "/incidents/INC-4471/recovery-verification", INVENTORY_VIEW, null),
      reading("/recoveries", INVENTORY_VIEW),
      reading("/starter-dataset", INVENTORY_VIEW),
      reading("/audit-events", AUDIT_VIEW),
      reading("/operation-rejections", AUDIT_VIEW),
      new Route("POST", "/movements", "/movements", INVENTORY_OPERATE, movement("TX-90001", "receipt", 1, 999)),
      new Route("POST", "/facts", "/facts", INVENTORY_OPERATE,
          "{\"transactionId\":\"TX-90002\",\"type\":\"receipt\",\"facility\":\"rtm\",\"zone\":\"PCK\",\"sku\":\"SKU-10432\",\"quantity\":1,"
              + "\"documentRef\":\"DOC-90002\",\"occurredAt\":\"2026-11-02T00:00:00Z\"}"),
      new Route("POST", "/incidents/{incidentRef}/recovery-previews", "/incidents/INC-4471/recovery-previews", RECOVERY_PREVIEW, null),
      new Route("POST", "/incidents/{incidentRef}/recovery-approvals", "/incidents/INC-4471/recovery-approvals", RECOVERY_APPROVE,
          "{\"previewId\":\"00000000-0000-0000-0000-000000000000\",\"planDigest\":\"" + "0".repeat(64) + "\"}"),
      new Route("POST", "/starter-dataset", "/starter-dataset", WORKSPACE_SETUP, null),
      reading("/security/summary", AUDIT_VIEW),
      reading("/security/alerts", AUDIT_VIEW),
      new Route("POST", "/security/scan", "/security/scan", AUDIT_VIEW, null),
      new Route("POST", "/security/alerts/{alertId}/resolution", "/security/alerts/00000000-0000-0000-0000-000000000000/resolution", SECURITY_MANAGE,
          "{\"resolution\":\"handled\"}"),
      new Route("POST", "/security/exports", "/security/exports", AUDIT_VIEW, "{\"kind\":\"alerts\",\"format\":\"csv\"}"));

  private static Route reading(String path, Permission permission) {
    return new Route("GET", path, path, permission, null);
  }

  private org.springframework.test.web.servlet.ResultActions call(Route route, UUID organization, Person person) throws Exception {
    String url = path(organization, route.example());
    return "GET".equals(route.method()) ? read(person, url) : send(person, url, key(), route.body());
  }

  @Test
  void everyWorkspaceRouteDeclaresThePermissionThisTableExpects() {
    Set<String> mapped = new LinkedHashSet<>();
    mappings.getHandlerMethods().forEach((info, handler) -> info.getPathPatternsCondition().getPatternValues().stream()
        .filter(p -> p.startsWith("/api/v1/organizations/"))
        .forEach(p -> {
          RequiresPermission required = handler.getMethodAnnotation(RequiresPermission.class);
          assertThat(required).as("permission on " + p).isNotNull();
          info.getMethodsCondition().getMethods()
              .forEach(m -> mapped.add(m.name() + " " + p.replace("/api/v1/organizations/{organizationId}", "") + " " + required.value()));
        }));
    assertThat(mapped).containsExactlyInAnyOrderElementsOf(ROUTES.stream().map(r -> r.method() + " " + r.template() + " " + r.permission()).toList());
  }

  @Test
  void withoutATokenEveryRouteRefusesAndNothingChanges() throws Exception {
    OrganizationContext org = duplicateIncident();
    for (Route route : ROUTES) {
      var request = "GET".equals(route.method()) ? get(path(org, route.example())) : post(path(org, route.example())).header("Idempotency-Key", key());
      if (route.body() != null) request.contentType("application/json").content(route.body());
      mvc.perform(request).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"));
    }
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    assertThat(rows("recovery_preview", org)).isZero();
  }

  @Test
  void eachRoleGetsExactlyItsPermissions() throws Exception {
    OrganizationContext org = duplicateIncident();
    for (Role role : Role.values()) {
      Person person = member(org, role);
      for (Route route : ROUTES) {
        MvcResult result = call(route, org.organizationId(), person).andReturn();
        int code = result.getResponse().getStatus();
        String what = role + " " + route.method() + " " + route.template() + " -> " + code;
        // The starter data also requires owning a personal workspace, so here it is refused for everyone.
        boolean allowed = role.permissions().contains(route.permission()) && route.permission() != WORKSPACE_SETUP;
        if (allowed) assertThat(code).as(what).isNotIn(401, 403).isLessThan(500);
        else assertThat(code).as(what).isEqualTo(403);
      }
    }
  }

  @Test
  void anotherWorkspaceIsRefusedExactlyLikeOneThatDoesNotExist() throws Exception {
    OrganizationContext victim = duplicateIncident();
    Person outsider = person();
    for (Route route : ROUTES) {
      MvcResult theirs = call(route, victim.organizationId(), outsider).andExpect(status().isForbidden()).andReturn();
      MvcResult missing = call(route, UUID.randomUUID(), outsider).andExpect(status().isForbidden()).andReturn();
      assertThat(ApiTestBase.<String>value(theirs, "$.message")).isEqualTo(value(missing, "$.message"));
      assertThat(ApiTestBase.<String>value(theirs, "$.code")).isEqualTo("ACCESS_DENIED");
    }
    assertThat(rows("inventory_event", victim)).isEqualTo(5);
    assertThat(rows("recovery_preview", victim) + rows("operation_rejection", victim) + rows("audit_event", victim)).isZero();
  }

  @Test
  void recordsOfAnotherWorkspaceCannotBeReachedThroughYourOwn() throws Exception {
    OrganizationContext theirs = duplicateIncident();
    OrganizationContext mine = newWarehouse();
    Person them = member(theirs, Role.ADMINISTRATOR);
    Person me = member(mine, Role.ADMINISTRATOR);
    MvcResult preview = send(them, path(theirs, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();

    read(me, path(mine, "/transactions/TX-88213")).andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("NOT_FOUND"));
    read(me, path(mine, "/incidents/INC-4471")).andExpect(status().isNotFound());
    read(me, path(mine, "/transactions")).andExpect(jsonPath("$.totalItems").value(0));
    read(me, path(mine, "/incidents")).andExpect(jsonPath("$.totalItems").value(0));
    read(me, path(mine, "/audit-events")).andExpect(jsonPath("$.totalItems").value(0));
    // Their reviewed preview is useless to me, even with its exact identifier and digest.
    send(me, path(mine, "/incidents/INC-4471/recovery-approvals"), key(), approval(preview, true))
        .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("NOT_FOUND")).andExpect(jsonPath("$.details").isEmpty());
    assertThat(rows("recovery_record", theirs)).isZero();
    // My refusal list says the same "not found", never that the identifier exists elsewhere.
    read(me, path(mine, "/operation-rejections")).andExpect(jsonPath("$.items[0].reason").value("NOT_FOUND"));
    read(me, path(mine, "/operation-rejections?reason=CROSS_ORGANIZATION")).andExpect(jsonPath("$.totalItems").value(0));
  }

  @Test
  void losingTheMembershipEndsAccessOnTheNextRequest() throws Exception {
    OrganizationContext org = duplicateIncident();
    Person person = member(org, Role.OPERATOR);
    read(person, path(org, "/inventory")).andExpect(status().isOk());
    asOwner("update organization_membership set status = 'suspended' where user_id = '" + person.userId() + "' and organization_id = '"
        + org.organizationId() + "'");
    read(person, path(org, "/inventory")).andExpect(status().isForbidden());
  }

  @Test
  void aSuspendedRemovedOrDisabledPersonIsRefusedOnEveryRouteEvenAsAdministrator() throws Exception {
    OrganizationContext org = duplicateIncident();
    for (String change : List.of("update organization_membership set status = 'suspended' where user_id = '%s'",
        "update organization_membership set status = 'removed' where user_id = '%s'", "update app_user set status = 'disabled' where id = '%s'")) {
      Person person = member(org, Role.ADMINISTRATOR);
      asOwner(change.formatted(person.userId()));
      for (Route route : ROUTES) {
        MvcResult result = call(route, org.organizationId(), person).andReturn();
        assertThat(result.getResponse().getStatus()).as(change + " " + route.method() + " " + route.template()).isEqualTo(403);
      }
    }
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    assertThat(rows("recovery_preview", org) + rows("audit_event", org) + rows("idempotency_record", org)).isZero();
  }

  @Test
  void theActorComesFromTheTokenNeverFromTheRequest() throws Exception {
    OrganizationContext org = duplicateIncident();
    Person person = member(org, Role.ADMINISTRATOR);
    String forged = movement("TX-93001", "receipt", 5, 0).replace("}", ",\"actorId\":\"someone-else\",\"organizationId\":\"" + UUID.randomUUID() + "\"}");
    send(person, path(org, "/movements"), key(), forged).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));

    send(person, path(org, "/movements"), key(), movement("TX-93001", "receipt", 5, beamsVersion(person, org)))
        .andExpect(status().isCreated());
    read(person, path(org, "/audit-events"))
        .andExpect(jsonPath("$.items[0].actorKind").value("authenticated"))
        .andExpect(jsonPath("$.items[0].actorId").value(person.userId().toString()))
        .andExpect(jsonPath("$.items[0].transactionId").value("TX-93001"));
  }

  @Test
  void otherMethodsAreRefusedAndHistoryCannotBeEditedOrDeleted() throws Exception {
    OrganizationContext org = duplicateIncident();
    String token = member(org, Role.ADMINISTRATOR).token();
    for (var request : List.of(delete(path(org, "/transactions/TX-88213")), put(path(org, "/transactions/TX-88213")), patch(path(org, "/inventory")))) {
      mvc.perform(request.header("Authorization", "Bearer " + token)).andExpect(status().isUnauthorized());
    }
    assertThat(rows("inventory_event", org)).isEqualTo(5);
  }

  @Test
  void onlyTheConfiguredFrontendMayCallFromABrowser() throws Exception {
    // The test profile configures no origin, so no cross-origin permission is granted at all.
    mvc.perform(options(path(UUID.randomUUID(), "/movements")).header("Origin", "https://elsewhere.example")
            .header("Access-Control-Request-Method", "POST"))
        .andExpect(header().doesNotExist("Access-Control-Allow-Origin"));
  }

  @Test
  void theApiDocumentationIsClosedUnlessEnabled() throws Exception {
    mvc.perform(get("/v3/api-docs")).andExpect(status().isUnauthorized());
    mvc.perform(get("/swagger-ui/index.html")).andExpect(status().isUnauthorized());
  }
}
