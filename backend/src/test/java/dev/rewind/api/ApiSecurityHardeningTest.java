package dev.rewind.api;

import static dev.rewind.support.Concurrency.awaitLockWaiters;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.AccessDeniedException;
import dev.rewind.access.AuthenticatedIdentity;
import dev.rewind.access.MembershipGuard;
import dev.rewind.access.Permission;
import dev.rewind.access.Role;
import dev.rewind.inventory.InventoryOperations;
import dev.rewind.operation.TransactionCheckpoints.Point;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.events.SecurityEvents;
import dev.rewind.platform.limits.PersistentRateLimiter;
import dev.rewind.platform.limits.RateLimitedException;
import dev.rewind.recovery.RecoveryService;
import dev.rewind.support.Concurrency;
import dev.rewind.support.TestIdp;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Suspension, forged and misused tokens, headers, inputs, durable budgets and security evidence. */
@TestPropertySource(properties = {"rewind.cors.allowed-origins=http://localhost:3001", "rewind.security-events.flush-interval=PT1H"})
class ApiSecurityHardeningTest extends ApiTestBase {

  @Autowired SecurityEvents events;
  @Autowired MembershipGuard guard;
  @Autowired PlatformTransactionManager transactions;

  private String hash(Person p) {
    return new AuthenticatedIdentity(TestIdp.ISSUER, p.subject(), null).fingerprint();
  }

  private org.springframework.test.web.servlet.ResultActions query(Person p, String url, String name, String value) throws Exception {
    return mvc.perform(get(url).queryParam(name, value).header("Authorization", "Bearer " + p.token()));
  }

  private long tallied(String category, String reason) {
    events.flush();
    return jdbc.sql("select coalesce(sum(occurrences), 0) from security_event where category = ? and reason = ?").params(category, reason)
        .query(Long.class).single();
  }

  // ---- suspension

  @Test
  void aDisabledAccountLearnsNothingAboutItself() throws Exception {
    Person person = person();
    asOwner("update app_user set status = 'disabled' where id = '" + person.userId() + "'");
    read(person, "/api/v1/me").andExpect(status().isForbidden()).andExpect(jsonPath("$.memberships").doesNotExist());
    send(person, "/api/v1/me/account", null, null).andExpect(status().isForbidden()).andExpect(jsonPath("$.memberships").doesNotExist());
  }

  @Test
  void aSuspensionCommittedWhileAMovementIsInFlightStopsIt() throws Exception {
    OrganizationContext org = duplicateIncident();
    Person operator = member(org, Role.OPERATOR);
    long version = beamsVersion(operator, org);
    var gate = checkpoints.pauseOnce(org, InventoryOperations.EXECUTE_MOVEMENT, Point.EFFECT_APPENDED);
    try (var pool = Executors.newSingleThreadExecutor()) {
      var write = pool.submit(() -> send(operator, path(org, "/movements"), key(), movement("TX-95001", "receipt", 3, version)).andReturn());
      gate.awaitReached();
      asOwner("update organization_membership set status = 'suspended' where user_id = '" + operator.userId() + "' and organization_id = '"
          + org.organizationId() + "'");
      gate.release();
      assertThat(write.get(20, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(403);
    }
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    assertThat(rows("audit_event", org) + rows("idempotency_record", org)).isZero();
  }

  @Test
  void aRoleTakenAwayWhileAnApprovalIsInFlightStopsIt() throws Exception {
    OrganizationContext org = duplicateIncident();
    Person approver = member(org, Role.RECOVERY_APPROVER);
    MvcResult preview = send(approver, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();
    String body = approval(preview, true);
    var gate = checkpoints.pauseOnce(org, RecoveryService.APPROVE, Point.STREAM_LOCKED);
    try (var pool = Executors.newSingleThreadExecutor()) {
      var write = pool.submit(() -> send(approver, path(org, "/incidents/INC-4471/recovery-approvals"), key(), body).andReturn());
      gate.awaitReached();
      asOwner("update organization_membership set role = 'viewer' where user_id = '" + approver.userId() + "' and organization_id = '"
          + org.organizationId() + "'");
      gate.release();
      assertThat(write.get(20, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(403);
    }
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    assertThat(rows("recovery_record", org) + rows("audit_event", org)).isZero();
  }

  @Test
  void onceTheGuardHasPassedASuspensionWaitsForThatWriteToFinish() throws Exception {
    OrganizationContext org = newWarehouse();
    Person operator = member(org, Role.OPERATOR);
    var tx = new TransactionTemplate(transactions);
    try (var pool = Executors.newSingleThreadExecutor()) {
      var suspension = tx.execute(s -> {
        guard.confirm(org.organizationId(), operator.userId(), Permission.INVENTORY_OPERATE);
        var update = pool.submit(() -> jdbc.sql("update organization_membership set status = 'suspended' where user_id = ? and organization_id = ?")
            .params(operator.userId(), org.organizationId()).update());
        try {
          awaitLockWaiters(1);
        } catch (Exception e) {
          throw new IllegalStateException(e);
        }
        assertThat(update.isDone()).isFalse();
        return update;
      });
      assertThat(suspension.get(10, TimeUnit.SECONDS)).isEqualTo(1);
    }
    assertThatThrownBy(() -> tx.executeWithoutResult(s -> guard.confirm(org.organizationId(), operator.userId(), Permission.INVENTORY_OPERATE)))
        .isInstanceOf(AccessDeniedException.class);
  }

  // ---- tokens

  @Test
  void unfinishedImpersonatedAndLongLivedSessionsAreRefused() throws Exception {
    Person person = person();
    getAs("/api/v1/me", TestIdp.token(person.subject()).claim("sts", "active").build()).andExpect(status().isOk());
    for (String token : List.of(TestIdp.token(person.subject()).claim("sts", "pending").build(),
        TestIdp.token(person.subject()).claim("act", java.util.Map.of("sub", "user_admin")).build(),
        TestIdp.token(person.subject()).lifetimeSeconds(600).build())) {
      getAs("/api/v1/me", token).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("INVALID_TOKEN"));
    }
  }

  @Test
  void aTokenWithSomeoneElsesClaimsPastedInFailsTheSignature() throws Exception {
    Person victim = person();
    Person attacker = person();
    String[] mine = attacker.token().split("\\.");
    String[] theirs = victim.token().split("\\.");
    getAs("/api/v1/me", mine[0] + "." + theirs[1] + "." + mine[2]).andExpect(status().isUnauthorized());
  }

  @Test
  void aTokenOutsideTheAuthorizationHeaderIsIgnored() throws Exception {
    Person person = person();
    mvc.perform(get("/api/v1/me").queryParam("access_token", person.token())).andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.code").value("AUTHENTICATION_REQUIRED"));
    mvc.perform(post("/api/v1/me/account").contentType("application/x-www-form-urlencoded").content("access_token=" + person.token()))
        .andExpect(status().isUnauthorized());
  }

  // ---- headers and cross-origin

  @Test
  void answersCarryProtectiveHeadersAndAreNeverCached() throws Exception {
    Person person = person();
    mvc.perform(get("/api/v1/me").secure(true).header("Authorization", "Bearer " + person.token()))
        .andExpect(status().isOk())
        .andExpect(header().string("Cache-Control", "no-cache, no-store, max-age=0, must-revalidate"))
        .andExpect(header().string("X-Content-Type-Options", "nosniff"))
        .andExpect(header().string("X-Frame-Options", "DENY"))
        .andExpect(header().string("Referrer-Policy", "no-referrer"))
        .andExpect(header().string("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"))
        .andExpect(header().string("Cross-Origin-Resource-Policy", "same-origin"))
        .andExpect(header().string("Cross-Origin-Opener-Policy", "same-origin"))
        .andExpect(header().exists("Permissions-Policy"))
        .andExpect(header().exists("Strict-Transport-Security"));
  }

  @Test
  void onlyTheExactConfiguredOriginIsAllowedAndNeverWithCookies() throws Exception {
    String url = path(UUID.randomUUID(), "/movements");
    mvc.perform(options(url).header("Origin", "http://localhost:3001").header("Access-Control-Request-Method", "POST"))
        .andExpect(header().string("Access-Control-Allow-Origin", "http://localhost:3001"))
        .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"));
    for (String origin : List.of("http://localhost:3002", "https://localhost:3001", "http://localhost.evil.example:3001", "null")) {
      mvc.perform(options(url).header("Origin", origin).header("Access-Control-Request-Method", "POST"))
          .andExpect(header().doesNotExist("Access-Control-Allow-Origin"));
    }
  }

  // ---- inputs

  @Test
  void brokenTextAndAbsurdTimesAreClearRefusalsNotServerErrors() throws Exception {
    OrganizationContext org = duplicateIncident();
    Person person = member(org, Role.ADMINISTRATOR);
    String fact = "{\"transactionId\":\"TX-96001\",\"type\":\"receipt\",\"facility\":\"rtm\",\"zone\":\"PCK\",\"sku\":\"SKU-10432\",\"quantity\":1,"
        + "\"documentRef\":\"DOC-96001\",\"occurredAt\":\"%s\",\"reportedActor\":\"%s\"}";
    for (String name : List.of("Scan\\u0000ner", "Scan\\nner", "Scan\\u202Ener")) {
      send(person, path(org, "/facts"), key(), fact.formatted("2026-11-02T00:00:00Z", name))
          .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
    }
    for (String when : List.of("+999999999-01-01T00:00:00Z", "1969-12-31T23:59:59Z", "2999-01-01T00:00:00Z")) {
      send(person, path(org, "/facts"), key(), fact.formatted(when, "Scanner")).andExpect(status().is4xxClientError());
    }
    // Raw values, so the server receives the characters themselves (a URL in a string would be encoded twice).
    query(person, path(org, "/products"), "search", "a\u0000b").andExpect(status().isBadRequest());
    query(person, path(org, "/transactions"), "occurredFrom", "+999999999-01-01T00:00:00Z").andExpect(status().isBadRequest());
    query(person, path(org, "/inventory/history"), "recordedAt", "+999999999-01-01T00:00:00Z").andExpect(status().isBadRequest());
    query(person, path(org, "/products"), "search", "' or 1=1 --").andExpect(status().isOk()).andExpect(jsonPath("$.totalItems").value(0));
    query(person, path(org, "/products"), "search", "%").andExpect(status().isOk()).andExpect(jsonPath("$.totalItems").value(0));
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    send(person, path(org, "/facts"), key(), fact.formatted("2026-11-02T00:00:00Z", "Zoë 中村 (dock 4)")).andExpect(status().isCreated());
  }

  // ---- durable budgets

  @Test
  void aBudgetSurvivesARestartAndReopensWhenItsWindowEnds() {
    String bucket = "test|" + UUID.randomUUID();
    var first = new PersistentRateLimiter(jdbc);
    for (int i = 0; i < 3; i++) first.acquire(bucket, 3, Duration.ofMinutes(1));
    var afterRestart = new PersistentRateLimiter(jdbc);
    assertThatThrownBy(() -> afterRestart.acquire(bucket, 3, Duration.ofMinutes(1)))
        .isInstanceOfSatisfying(RateLimitedException.class, e -> assertThat(e.retryAfterSeconds()).isBetween(1L, 60L));
    jdbc.sql("update rate_limit_counter set ends_at = statement_timestamp() - interval '1 second' where bucket = ?").param(bucket).update();
    afterRestart.acquire(bucket, 3, Duration.ofMinutes(1));
  }

  @Test
  void simultaneousRequestsCannotExceedABudget() throws Exception {
    String bucket = "test|" + UUID.randomUUID();
    var limiter = new PersistentRateLimiter(jdbc);
    List<Callable<Boolean>> calls = new ArrayList<>();
    for (int i = 0; i < 12; i++) {
      calls.add(() -> {
        limiter.acquire(bucket, 5, Duration.ofMinutes(1));
        return true;
      });
    }
    var results = Concurrency.race(calls);
    assertThat(results.stream().filter(Concurrency.Result::ok).count()).isEqualTo(5);
    assertThat(results.stream().filter(r -> !r.ok())).allMatch(r -> r.error() instanceof RateLimitedException);
  }

  @Test
  void theDailyWriteBudgetIsEnforcedOverTheApiAndStoresNoIdentity() throws Exception {
    Person person = person();
    send(person, "/api/v1/me/account", null, null).andExpect(status().isOk());
    assertThat(jdbc.sql("select count(*) from rate_limit_counter where bucket = ?").param("write-day|" + hash(person)).query(Long.class).single())
        .isEqualTo(1);
    jdbc.sql("update rate_limit_counter set used = 100000000 where bucket = ?").param("write-day|" + hash(person)).update();
    send(person, "/api/v1/me/account", null, null).andExpect(status().isTooManyRequests()).andExpect(header().exists("Retry-After"));
    assertThat(jdbc.sql("select count(*) from rate_limit_counter where bucket like ?").param("%" + person.subject() + "%").query(Long.class).single())
        .isZero();
  }

  // ---- security evidence

  @Test
  void refusedTokensAreTalliedByKindWithoutAnythingFromTheToken() throws Exception {
    long expired = tallied("authentication", "TOKEN_EXPIRED");
    long origin = tallied("authentication", "TOKEN_WRONG_ORIGIN");
    long unreadable = tallied("authentication", "TOKEN_UNREADABLE");
    String subject = TestIdp.newSubject();
    for (int i = 0; i < 20; i++) getAs("/api/v1/me", TestIdp.token(subject).expiredSecondsAgo(300).build()).andExpect(status().isUnauthorized());
    getAs("/api/v1/me", TestIdp.token(subject).authorizedParty("someOtherApplication000000000000").build()).andExpect(status().isUnauthorized());
    getAs("/api/v1/me", "not-a-token").andExpect(status().isUnauthorized());
    assertThat(tallied("authentication", "TOKEN_EXPIRED") - expired).isEqualTo(20);
    assertThat(tallied("authentication", "TOKEN_WRONG_ORIGIN") - origin).isEqualTo(1);
    assertThat(tallied("authentication", "TOKEN_UNREADABLE") - unreadable).isEqualTo(1);
    assertThat(jdbc.sql("select count(*) from security_event where reason = 'TOKEN_EXPIRED'").query(Long.class).single())
        .as("repeats share a row").isLessThan(5);
    assertThat(jdbc.sql("select count(*) from security_event e where e::text like any (array[?, '%eyJ%', '%other-site%'])").param("%" + subject + "%")
        .query(Long.class).single()).isZero();
  }

  @Test
  void refusedAccessRecordsWhoWhereAndWhatButNeverAnOrganizationThatDoesNotExist() throws Exception {
    OrganizationContext victim = newWarehouse();
    Person outsider = person();
    for (int i = 0; i < 30; i++) read(outsider, path(UUID.randomUUID(), "/inventory")).andExpect(status().isForbidden());
    read(outsider, path(victim, "/audit-events")).andExpect(status().isForbidden());
    events.flush();
    record Row(UUID user, UUID organization, String permission, long count) {}
    List<Row> rows = jdbc.sql("""
            select user_id, organization_id, permission, sum(occurrences) as n from security_event
            where subject_hash = ? and category = 'access' and reason = 'NOT_A_MEMBER' group by user_id, organization_id, permission""")
        .param(hash(outsider))
        .query((rs, n) -> new Row(rs.getObject("user_id", UUID.class), rs.getObject("organization_id", UUID.class), rs.getString("permission"),
            rs.getLong("n")))
        .list();
    assertThat(rows).containsExactlyInAnyOrder(new Row(outsider.userId(), null, "INVENTORY_VIEW", 30),
        new Row(outsider.userId(), victim.organizationId(), "AUDIT_VIEW", 1));
  }

  @Test
  void accountAndMembershipChangesAreRecordedEvenWhenMadeByHand() throws Exception {
    OrganizationContext org = newWarehouse();
    Person person = member(org, Role.VIEWER);
    asOwner("update organization_membership set role = 'operator' where user_id = '" + person.userId() + "' and organization_id = '"
        + org.organizationId() + "'");
    asOwner("update organization_membership set status = 'suspended' where user_id = '" + person.userId() + "' and organization_id = '"
        + org.organizationId() + "'");
    asOwner("update app_user set status = 'disabled' where id = '" + person.userId() + "'");
    assertThat(jdbc.sql("select reason from security_event where user_id = ? and category = 'account' order by id").param(person.userId())
        .query(String.class).list())
        .containsExactly("ACCOUNT_CREATED", "MEMBERSHIP_ADDED", "MEMBERSHIP_ADDED", "ROLE_CHANGED", "MEMBERSHIP_SUSPENDED", "ACCOUNT_DISABLED");
  }

  @Test
  void theEvidenceCannotBeRewrittenOrRemoved() throws Exception {
    person();
    assertPermissionDenied(() -> jdbc.sql("delete from security_event").update());
    assertPermissionDenied(() -> jdbc.sql("update security_event set reason = 'NOTHING'").update());
    assertPermissionDenied(() -> jdbc.sql("truncate security_event").update());
  }

  @Test
  void evenTheOwnerCannotRewriteEvidenceOrShrinkACounter() {
    person();
    for (String sql : List.of("update security_event set reason = 'NOTHING'", "delete from security_event", "truncate security_event")) {
      assertThatThrownBy(() -> asOwner(sql)).as(sql).hasMessageContaining("append-only");
    }
  }
}
