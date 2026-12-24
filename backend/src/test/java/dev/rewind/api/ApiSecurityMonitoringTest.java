package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.AuthenticatedIdentity;
import dev.rewind.access.Role;
import dev.rewind.ledger.EventType;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.monitoring.AlertService;
import dev.rewind.monitoring.SecurityScanner;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.events.ActivitySignal;
import dev.rewind.platform.events.SecurityEvents;
import dev.rewind.support.TestIdp;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;

/** What the rules report, what they leave alone, and who may see it. Real PostgreSQL. */
@TestPropertySource(properties = "rewind.security-events.flush-interval=PT1H")
class ApiSecurityMonitoringTest extends ApiTestBase {

  @Autowired SecurityScanner scanner;
  @Autowired AlertService alerts;
  @Autowired SecurityEvents events;
  @Autowired ActivitySignal activity;

  private java.time.OffsetDateTime serverScannedUntil() {
    return jdbc.sql("select scanned_until from security_scan where scope = 'server'").query(java.time.OffsetDateTime.class).single();
  }

  @Test
  void theScheduledCheckLeavesTheDatabaseAloneWhenNothingHappened() throws Exception {
    activity.mark();
    scanner.scanWhenActive();
    var first = serverScannedUntil();
    scanner.scanWhenActive();
    assertThat(serverScannedUntil()).isEqualTo(first);

    Person owner = person();
    long quiet = activity.current();
    read(owner, "/api/v1/me").andExpect(status().isOk());
    assertThat(activity.current()).isEqualTo(quiet); // reading creates nothing to check
    send(owner, "/api/v1/me/account", null, null).andExpect(status().isOk());
    assertThat(activity.current()).isGreaterThan(quiet);
    scanner.scanWhenActive();
    assertThat(serverScannedUntil()).isAfter(first);
  }

  private void scan(OrganizationContext org) {
    events.flush();
    scanner.scan(org.organizationId());
  }

  private List<AlertService.Alert> open(OrganizationContext org) {
    return alerts.list(org, "open", 0, 100).items();
  }

  private List<AlertService.Alert> open(OrganizationContext org, String rule) {
    return open(org).stream().filter(a -> a.rule().equals(rule)).toList();
  }

  private String hash(Person p) {
    return new AuthenticatedIdentity(TestIdp.ISSUER, p.subject(), null).fingerprint();
  }

  private OrganizationContext stocked(int beams, int liners) {
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, beams), opening("OPEN-L", LINERS, liners)));
    return org;
  }

  private void adjust(OrganizationContext org, String id, dev.rewind.catalog.PositionRef position, int quantity, int minute, String actor) {
    store.importHistory(org, List.of(recorded(
        NewInventoryEvent.movement(id, EventType.ADJUSTMENT, position, quantity, "ADJ-" + id, at(minute), actor), at(minute))));
  }

  private void denied(Person p, OrganizationContext org, int times) throws Exception {
    for (int i = 0; i < times; i++) read(p, path(org, "/inventory")).andExpect(status().isForbidden());
  }

  private void conflict(Person p, OrganizationContext org, String id) throws Exception {
    send(p, path(org, "/movements"), key(), movement(id, "receipt", 1, 999)).andExpect(status().isConflict());
  }

  // ---- stock entries

  @Test
  void aDuplicateIsReportedOnceWithItsEvidenceAndClosesWhenTheLedgerIsCorrected() throws Exception {
    OrganizationContext org = duplicateIncident();
    scan(org);
    scan(org);
    assertThat(open(org)).singleElement().satisfies(a -> {
      assertThat(a.rule()).isEqualTo("DUPLICATE_ENTRY");
      assertThat(a.severity()).isEqualTo("high");
      assertThat(a.occurrences()).isEqualTo(2);
      assertThat(a.evidence()).containsEntry("incidentRef", "INC-4471").containsEntry("quantity", -86).containsEntry("secondsApart", 60)
          .containsEntry("transactions", List.of("TX-88213", "TX-88214"));
    });

    Person approver = member(org, Role.RECOVERY_APPROVER);
    MvcResult preview = send(approver, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();
    send(approver, path(org, "/incidents/INC-4471/recovery-approvals"), key(), approval(preview, true)).andExpect(status().isCreated());
    scan(org);
    assertThat(open(org, "DUPLICATE_ENTRY")).isEmpty();
    assertThat(alerts.list(org, "resolved", 0, 10).items()).singleElement().satisfies(a -> assertThat(a.resolution()).isEqualTo("corrected"));
  }

  @Test
  void theStarterDataRaisesExactlyTheOneDuplicateItContains() throws Exception {
    Person owner = person();
    send(owner, path(owner.personalWorkspace(), "/starter-dataset"), null, null).andExpect(status().isCreated());
    OrganizationContext org = organizations.findById(owner.personalWorkspace()).orElseThrow();
    scan(org);
    // 2,067 entries, two corrected incidents and the owner's own access: one finding.
    assertThat(open(org)).singleElement().satisfies(a -> {
      assertThat(a.rule()).isEqualTo("DUPLICATE_ENTRY");
      assertThat(a.evidence()).containsEntry("transactions", List.of("TX-88213", "TX-88214"));
    });
  }

  @Test
  void ordinaryWorkAndSingleSlipsRaiseNothing() throws Exception {
    OrganizationContext org = stocked(520, 400);
    Person operator = member(org, Role.OPERATOR);
    Person viewer = member(org, Role.VIEWER);
    send(operator, path(org, "/movements"), key(), movement("TX-1", "receipt", 40, beamsVersion(operator, org))).andExpect(status().isCreated());
    String sale = movement("TX-2", "sale", -30, beamsVersion(operator, org));
    String once = key();
    send(operator, path(org, "/movements"), once, sale).andExpect(status().isCreated());
    send(operator, path(org, "/movements"), once, sale).andExpect(status().isOk()); // a safe retry, not a conflict
    send(operator, path(org, "/movements"), key(), movement("TX-3", "adjustment", -19, beamsVersion(operator, org))).andExpect(status().isCreated());
    conflict(operator, org, "TX-4");
    conflict(operator, org, "TX-5");
    read(viewer, path(org, "/audit-events")).andExpect(status().isForbidden());
    scan(org);
    assertThat(open(org)).isEmpty();
    assertThat(alerts.summary(org).lastCheckedAt()).isNotNull();
  }

  @Test
  void anAdjustmentIsLargeByItsSizeOrByItsShareOfTheStockHeld() throws Exception {
    OrganizationContext org = stocked(1_000, 80);
    adjust(org, "TX-A", BEAMS, -99, 1, "Desk 1");       // under 100 units and under a quarter
    adjust(org, "TX-B", LINERS, -19, 2, "Desk 2");      // under the minimum for a share
    adjust(org, "TX-C", LINERS, 20, 3, "Desk 3");       // 20 of 61 held: a third
    adjust(org, "TX-D", BEAMS, -100, 4, "Desk 4");      // 100 units
    adjust(org, "TX-E", BEAMS, -450, 5, "Desk 5");      // more than half of 801 held
    adjust(org, "TX-F", BEAMS_ON_PICK_FACE, 99, 6, "Desk 6"); // stock unknown: only size counts
    scan(org);
    assertThat(open(org, "LARGE_ADJUSTMENT")).extracting(a -> ((List<?>) a.evidence().get("transactions")).getFirst() + " " + a.severity())
        .containsExactlyInAnyOrder("TX-C medium", "TX-D medium", "TX-E high");
  }

  @Test
  void repeatedRemovalsByOneSourceAreReportedAtTheFourthAndThenCounted() throws Exception {
    OrganizationContext org = stocked(900, 100);
    for (int i = 1; i <= 3; i++) adjust(org, "TX-W" + i, BEAMS, -5, i * 60, "Scanner 9");
    adjust(org, "TX-OTHER", BEAMS, -5, 200, "Scanner 2");
    scan(org);
    assertThat(open(org)).isEmpty();
    adjust(org, "TX-W4", BEAMS, -5, 240, "Scanner 9");
    scan(org);
    adjust(org, "TX-W5", BEAMS, -5, 300, "Scanner 9");
    scan(org);
    assertThat(open(org, "REPEATED_WRITE_DOWNS")).singleElement().satisfies(a -> {
      assertThat(a.occurrences()).isEqualTo(5);
      assertThat(a.evidence()).containsEntry("reportedActor", "Scanner 9").containsEntry("totalUnits", -25);
    });
  }

  // ---- refused requests

  @Test
  void anOutsiderIsReportedAfterThreeAttemptsAndNeverNamed() throws Exception {
    OrganizationContext org = stocked(10, 10);
    OrganizationContext other = stocked(10, 10);
    Person outsider = person();
    denied(outsider, org, 2);
    scan(org);
    assertThat(open(org)).isEmpty();
    denied(outsider, org, 1);
    scan(org);
    assertThat(open(org)).singleElement().satisfies(a -> {
      assertThat(a.rule()).isEqualTo("OUTSIDER_ATTEMPTS");
      assertThat(a.severity()).isEqualTo("high");
      assertThat(a.occurrences()).isEqualTo(3);
      assertThat(a.evidence()).containsEntry("accountRef", hash(outsider).substring(0, 8)).doesNotContainKey("userId");
      assertThat(a.evidence().toString()).doesNotContain(outsider.userId().toString(), hash(outsider), outsider.subject());
    });
    denied(outsider, org, 4);
    scan(org);
    assertThat(open(org)).singleElement().satisfies(a -> assertThat(a.occurrences()).isEqualTo(7));
    scan(other);
    assertThat(open(other)).isEmpty();
  }

  @Test
  void aSuspendedMemberTakesTenAttemptsAndAMemberWithoutPermissionFive() throws Exception {
    OrganizationContext org = stocked(10, 10);
    Person former = member(org, Role.OPERATOR);
    asOwner("update organization_membership set status = 'suspended' where user_id = '" + former.userId() + "' and organization_id = '"
        + org.organizationId() + "'");
    denied(former, org, 9); // what one open screen produces when it is suspended under you
    Person viewer = member(org, Role.VIEWER);
    for (int i = 0; i < 4; i++) read(viewer, path(org, "/audit-events")).andExpect(status().isForbidden());
    scan(org);
    assertThat(open(org)).isEmpty();
    denied(former, org, 1);
    read(viewer, path(org, "/audit-events")).andExpect(status().isForbidden());
    scan(org);
    assertThat(open(org)).extracting(AlertService.Alert::rule, a -> a.evidence().get("userId"))
        .containsExactlyInAnyOrder(tuple("FORMER_MEMBER_ATTEMPTS", former.userId().toString()),
            tuple("PERMISSION_ATTEMPTS", viewer.userId().toString()));
    assertThat(open(org, "PERMISSION_ATTEMPTS").getFirst().evidence()).containsEntry("permissions", List.of("AUDIT_VIEW"));
  }

  @Test
  void manyRefusedRequestsFromOneAccountAreALowNote() {
    OrganizationContext org = stocked(10, 10);
    Person flood = person();
    for (int i = 0; i < 20; i++) {
      events.record(SecurityEvents.Category.LIMIT, "RATE_LIMITED", TestIdp.ISSUER, flood.subject(), hash(flood), org.organizationId(), null);
    }
    scan(org);
    assertThat(open(org)).singleElement().satisfies(a -> assertThat(a.rule() + " " + a.severity()).isEqualTo("REQUEST_FLOOD low"));
  }

  // ---- conflicting changes

  @Test
  void repeatedConflictsAndReusedKeysAreReported() throws Exception {
    OrganizationContext org = stocked(520, 40);
    Person operator = member(org, Role.OPERATOR);
    for (int i = 0; i < 4; i++) conflict(operator, org, "TX-C" + i);
    scan(org);
    assertThat(open(org)).isEmpty();
    conflict(operator, org, "TX-C4");
    String reused = key();
    send(operator, path(org, "/movements"), reused, movement("TX-K", "receipt", 1, beamsVersion(operator, org))).andExpect(status().isCreated());
    for (int i = 2; i <= 3; i++) {
      send(operator, path(org, "/movements"), reused, movement("TX-K", "receipt", i, 1)).andExpect(status().isConflict());
    }
    scan(org);
    assertThat(open(org)).extracting(AlertService.Alert::rule, AlertService.Alert::occurrences)
        .containsExactlyInAnyOrder(tuple("CONFLICTING_CHANGES", 5),
            tuple("REUSED_REQUEST_KEY", 2));
  }

  // ---- privileged activity

  @Test
  void newAdministratorsAreReportedButNotSomeonesOwnWorkspace() throws Exception {
    Person owner = person();
    OrganizationContext own = organizations.findById(owner.personalWorkspace()).orElseThrow();
    scan(own);
    assertThat(open(own)).isEmpty();

    OrganizationContext org = stocked(10, 10);
    Person promoted = member(org, Role.VIEWER);
    member(org, Role.OPERATOR);
    scan(org);
    assertThat(open(org)).isEmpty();
    asOwner("update organization_membership set role = 'administrator' where user_id = '" + promoted.userId() + "' and organization_id = '"
        + org.organizationId() + "'");
    scan(org);
    scan(org);
    assertThat(open(org)).singleElement().satisfies(a -> {
      assertThat(a.rule()).isEqualTo("ADMIN_ACCESS_GRANTED");
      assertThat(a.evidence()).containsEntry("role", "administrator").containsEntry("userId", promoted.userId().toString());
    });
  }

  @Test
  void approvingACorrectionOfYourOwnEntryIsReportedOnlyWhenSomeoneElseCouldHave() throws Exception {
    for (boolean othersExist : new boolean[] {true, false}) {
      OrganizationContext org = duplicateIncident();
      Person approver = member(org, Role.RECOVERY_APPROVER);
      if (othersExist) member(org, Role.OPERATOR);
      // The fixture's entries were imported; say this person recorded the flagged one.
      asOwner("insert into audit_event (organization_id, action, outcome, actor_kind, actor_id, correlation_id, event_id, details) values ('"
          + org.organizationId() + "', 'inventory.movement_executed', 'succeeded', 'authenticated', '" + approver.userId() + "', gen_random_uuid(), "
          + "(select id from inventory_event where organization_id = '" + org.organizationId() + "' and transaction_id = 'TX-88214'), '{}')");
      MvcResult preview = send(approver, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();
      send(approver, path(org, "/incidents/INC-4471/recovery-approvals"), key(), approval(preview, true)).andExpect(status().isCreated());
      scan(org);
      assertThat(open(org, "SELF_APPROVED_CORRECTION")).hasSize(othersExist ? 1 : 0);
      // The fixture has no physical count, so the approval said the evidence was missing.
      assertThat(open(org, "UNSUPPORTED_CORRECTION")).hasSize(1);
    }
  }

  // ---- resolving, permissions, isolation

  @Test
  void anAdministratorClosesAnAlertOnceAndItStaysClosedUntilSomethingNewHappens() throws Exception {
    OrganizationContext org = stocked(10, 10);
    Person admin = member(org, Role.ADMINISTRATOR);
    Person approver = member(org, Role.RECOVERY_APPROVER);
    Person outsider = person();
    denied(outsider, org, 3);
    scan(org);
    UUID id = open(org, "OUTSIDER_ATTEMPTS").getFirst().id();
    String url = path(org, "/security/alerts/" + id + "/resolution");

    send(approver, url, null, "{\"resolution\":\"expected\"}").andExpect(status().isForbidden());
    send(admin, url, null, "{\"resolution\":\"ignored\"}").andExpect(status().isBadRequest());
    send(admin, url, null, "{\"resolution\":\"expected\"}").andExpect(status().isOk()).andExpect(jsonPath("$.status").value("resolved"));
    send(admin, url, null, "{\"resolution\":\"expected\"}").andExpect(status().isOk());
    send(admin, url, null, "{\"resolution\":\"false_alarm\"}").andExpect(status().isUnprocessableEntity());
    assertThat(jdbc.sql("select count(*) from audit_event where organization_id = ? and action = 'security.alert_resolved'")
        .param(org.organizationId()).query(Long.class).single()).isEqualTo(1);

    scan(org);
    assertThat(open(org, "OUTSIDER_ATTEMPTS")).isEmpty();
    assertThatThrownBy(() -> jdbc.sql("update security_alert set status = 'open', resolution = null, resolved_at = null, resolved_by = null where id = ?")
        .param(id).update()).hasMessageContaining("security_alert");
  }

  @Test
  void oneWorkspaceCanNeitherSeeNorCloseAnothersAlerts() throws Exception {
    OrganizationContext theirs = duplicateIncident();
    OrganizationContext mine = stocked(10, 10);
    Person me = member(mine, Role.ADMINISTRATOR);
    scan(theirs);
    scan(mine);
    UUID id = open(theirs, "DUPLICATE_ENTRY").getFirst().id();
    read(me, path(mine, "/security/alerts")).andExpect(status().isOk()).andExpect(jsonPath("$.items[?(@.rule=='DUPLICATE_ENTRY')]").isEmpty());
    send(me, path(mine, "/security/alerts/" + id + "/resolution"), null, "{\"resolution\":\"handled\"}").andExpect(status().isNotFound());
    read(me, path(theirs, "/security/alerts")).andExpect(status().isForbidden());
    assertThat(open(theirs, "DUPLICATE_ENTRY")).hasSize(1);
  }

  @Test
  void twoScansAtOnceReportOneThingOnce() throws Exception {
    OrganizationContext org = duplicateIncident();
    try (var pool = Executors.newFixedThreadPool(4)) {
      var runs = java.util.stream.IntStream.range(0, 4).mapToObj(i -> pool.submit(() -> scanner.scan(org.organizationId()))).toList();
      for (var run : runs) run.get(30, TimeUnit.SECONDS);
    }
    assertThat(open(org)).hasSize(1);
  }

  // ---- the server's own

  @Test
  void refusalsThatNameNoWorkspaceBecomeAServerAlertThatNoWorkspaceSees() throws Exception {
    Person person = person();
    String wrongSite = TestIdp.token(person.subject()).claim("azp", "https://elsewhere.example").build();
    for (int i = 0; i < 20; i++) getAs("/api/v1/me", wrongSite).andExpect(status().isUnauthorized());
    events.flush();
    scanner.scanServer();
    assertThat(jdbc.sql("""
            select occurrences from security_alert where organization_id is null and rule = 'SIGN_IN_FAILURES' and subject_key = 'TOKEN_WRONG_ORIGIN'
            order by detected_at desc limit 1""").query(Integer.class).single()).isGreaterThanOrEqualTo(20);
    OrganizationContext org = stocked(10, 10);
    Person admin = member(org, Role.ADMINISTRATOR);
    scan(org);
    read(admin, path(org, "/security/alerts")).andExpect(jsonPath("$.items[?(@.rule=='SIGN_IN_FAILURES')]").isEmpty());
  }

  // ---- exports and storage

  @Test
  void exportsHoldOnlyThisWorkspaceNameNoOutsiderAndAreThemselvesRecorded() throws Exception {
    OrganizationContext org = duplicateIncident();
    OrganizationContext other = duplicateIncident();
    Person admin = member(org, Role.ADMINISTRATOR);
    Person operator = member(org, Role.OPERATOR);
    Person outsider = person();
    Person elsewhere = member(other, Role.ADMINISTRATOR);
    denied(outsider, org, 3);
    scan(org);
    scan(other);

    send(operator, path(org, "/security/exports"), null, "{\"kind\":\"audit\",\"format\":\"csv\"}").andExpect(status().isForbidden());
    scan(org);
    String events = value(send(admin, path(org, "/security/exports"), null, "{\"kind\":\"events\",\"format\":\"csv\"}")
        .andExpect(status().isOk()).andReturn(), "$.content");
    assertThat(events).contains("NOT_A_MEMBER", hash(outsider).substring(0, 8))
        .doesNotContain(hash(outsider), outsider.userId().toString(), outsider.subject(), elsewhere.userId().toString());
    MvcResult found = send(admin, path(org, "/security/exports"), null, "{\"kind\":\"alerts\",\"format\":\"json\"}").andExpect(status().isOk()).andReturn();
    assertThat(ApiTestBase.<String>value(found, "$.content")).contains("OUTSIDER_ATTEMPTS", "TX-88214").doesNotContain(elsewhere.userId().toString());
    assertThat(ApiTestBase.<String>value(found, "$.filename")).startsWith("rewind-alerts-").endsWith(".json");
    String audit = value(send(admin, path(org, "/security/exports"), null, "{\"kind\":\"audit\",\"format\":\"json\"}").andReturn(), "$.content");
    assertThat(audit).contains("security.export_created");
    send(admin, path(org, "/security/exports"), null, "{\"kind\":\"users\",\"format\":\"csv\"}").andExpect(status().isBadRequest());
  }

  @Test
  void storageIsBoundedAndOnlyOldRecordsCanBeRemoved() throws Exception {
    OrganizationContext org = stocked(10, 10);
    for (int days : new int[] {100, 40}) {
      asOwner("insert into security_event (window_start, bucket, category, reason, organization_id, first_seen_at, last_seen_at) values ("
          + "now() - interval '" + days + " days', 'old-" + days + "', 'access', 'NOT_A_MEMBER', '" + org.organizationId() + "', now() - interval '"
          + days + " days', now() - interval '" + days + " days')");
    }
    scanner.removeExpired();
    assertThat(jdbc.sql("select bucket from security_event where organization_id = ? order by bucket").param(org.organizationId())
        .query(String.class).list()).containsExactly("old-40");

    Person[] people = {person(), person(), person(), person(), person()};
    // Account and membership records do not use up the allowance, so creating people cannot crowd out evidence.
    long today = jdbc.sql("select count(*) from security_event where category <> 'account' and window_start >= date_trunc('day', now(), 'UTC')")
        .query(Long.class).single();
    var small = new SecurityEvents(jdbc, Duration.ofHours(1), (int) today + 2, new ActivitySignal());
    long before = jdbc.sql("select coalesce(sum(occurrences), 0) from security_event where reason = 'STORAGE_FULL'").query(Long.class).single();
    for (Person p : people) small.record(SecurityEvents.Category.ACCESS, "NOT_A_MEMBER", null, null, hash(p), org.organizationId(), null);
    small.flush();
    assertThat(jdbc.sql("select count(*) from security_event where organization_id = ? and subject_hash is not null").param(org.organizationId())
        .query(Long.class).single()).isEqualTo(2);
    assertThat(jdbc.sql("select coalesce(sum(occurrences), 0) from security_event where reason = 'STORAGE_FULL'").query(Long.class).single() - before)
        .isEqualTo(3);

    // The application may not delete at all; the owner may not delete anything recent.
    assertPermissionDenied(() -> jdbc.sql("delete from security_event").update());
    assertThatThrownBy(() -> asOwner("delete from security_event where organization_id = '" + org.organizationId() + "' and subject_hash is not null"))
        .hasMessageContaining("30 days");
    OrganizationContext duplicated = duplicateIncident();
    scan(duplicated);
    assertPermissionDenied(() -> jdbc.sql("delete from security_alert").update());
    assertThatThrownBy(() -> asOwner("delete from security_alert where organization_id = '" + duplicated.organizationId() + "'"))
        .hasMessageContaining("security_alert");
    // Even asked to keep nothing, the retention function keeps the last 30 days.
    jdbc.sql("select remove_expired_security_records(0, 0)").query(Integer.class).single();
    assertThat(jdbc.sql("select count(*) from security_event where organization_id = ?").param(org.organizationId()).query(Long.class).single())
        .isEqualTo(2);
  }
}
