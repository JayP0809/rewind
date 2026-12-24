package dev.rewind.access;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.AuthTestBase;
import dev.rewind.support.TestIdp;
import java.sql.SQLException;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;

/** Membership, status and role decisions, and the database rules that back them. */
class AccessAuthorizationTest extends AuthTestBase {

  @Autowired AccountService accounts;
  @Autowired AccessService access;
  @Autowired MembershipService memberships;

  private record Person(AuthenticatedIdentity identity, UUID userId) {}

  private Person person() {
    var identity = new AuthenticatedIdentity(TestIdp.ISSUER, TestIdp.newSubject(), null);
    return new Person(identity, accounts.provision(identity).account().id());
  }

  /** A person with a role in an organization they did not create. */
  private Person memberOf(OrganizationContext org, Role role) {
    Person p = person();
    asOwnerUnchecked("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '"
        + org.organizationId() + "', '" + p.userId() + "', '" + role.dbValue() + "')");
    return p;
  }

  /** A user row with no identity, membership or workspace, for constraint tests. */
  private UUID bareUser() {
    UUID id = UUID.randomUUID();
    asOwnerUnchecked("insert into app_user (id) values ('" + id + "')");
    return id;
  }

  private static void asOwnerUnchecked(String sql) {
    try {
      asOwner(sql);
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  private void assertDenied(Person p, UUID org, Permission permission, AccessDenial reason) {
    assertThatThrownBy(() -> access.authorize(p.identity(), org, permission))
        .isInstanceOfSatisfying(AccessDeniedException.class, e -> assertThat(e.reason()).isEqualTo(reason));
  }

  @Test
  void aSignedInPersonWithoutAnAccountHasNoAccess() {
    var org = newOrganization();
    var stranger = new AuthenticatedIdentity(TestIdp.ISSUER, TestIdp.newSubject(), null);
    assertDenied(new Person(stranger, null), org.organizationId(), Permission.INVENTORY_VIEW, AccessDenial.UNKNOWN_ACCOUNT);
  }

  @Test
  void anAccountWithoutAMembershipHasNoAccess() {
    var org = newOrganization();
    assertDenied(person(), org.organizationId(), Permission.INVENTORY_VIEW, AccessDenial.NOT_A_MEMBER);
  }

  @Test
  void anOrganizationThatDoesNotExistIsRefusedLikeOneTheyDoNotBelongTo() {
    assertDenied(person(), UUID.randomUUID(), Permission.INVENTORY_VIEW, AccessDenial.NOT_A_MEMBER);
  }

  @Test
  void suspendedAndRemovedMembershipsAndDisabledAccountsAreRefused() throws Exception {
    var org = newOrganization();
    var admin = memberOf(org, Role.ADMINISTRATOR);
    var member = memberOf(org, Role.OPERATOR);
    assertThat(access.authorize(member.identity(), org.organizationId(), Permission.INVENTORY_OPERATE).role()).isEqualTo(Role.OPERATOR);
    var adminAccess = access.authorize(admin.identity(), org.organizationId(), Permission.MEMBERS_MANAGE);

    memberships.setStatus(adminAccess, member.userId(), MembershipStatus.SUSPENDED);
    assertDenied(member, org.organizationId(), Permission.INVENTORY_VIEW, AccessDenial.MEMBERSHIP_INACTIVE);
    memberships.setStatus(adminAccess, member.userId(), MembershipStatus.REMOVED);
    assertDenied(member, org.organizationId(), Permission.INVENTORY_VIEW, AccessDenial.MEMBERSHIP_INACTIVE);
    memberships.setStatus(adminAccess, member.userId(), MembershipStatus.ACTIVE);
    assertThat(access.authorize(member.identity(), org.organizationId(), Permission.INVENTORY_VIEW)).isNotNull();

    asOwner("update app_user set status = 'disabled' where id = '" + member.userId() + "'");
    assertDenied(member, org.organizationId(), Permission.INVENTORY_VIEW, AccessDenial.ACCOUNT_DISABLED);
  }

  @ParameterizedTest
  @EnumSource(Role.class)
  void eachRoleCanDoExactlyWhatItGrants(Role role) {
    var org = newOrganization();
    var p = memberOf(org, role);
    for (Permission permission : Permission.values()) {
      if (role.grants(permission)) {
        assertThat(access.authorize(p.identity(), org.organizationId(), permission).has(permission)).as(role + " " + permission).isTrue();
      } else {
        assertDenied(p, org.organizationId(), permission, AccessDenial.INSUFFICIENT_PERMISSION);
      }
    }
  }

  @Test
  void theRoleTableMatchesTheDocumentedModel() {
    assertThat(Role.VIEWER.permissions()).containsExactly(Permission.INVENTORY_VIEW);
    assertThat(Role.OPERATOR.permissions()).containsExactlyInAnyOrder(Permission.INVENTORY_VIEW, Permission.INVENTORY_OPERATE, Permission.RECOVERY_PREVIEW);
    assertThat(Role.RECOVERY_APPROVER.permissions()).containsExactlyInAnyOrder(Permission.INVENTORY_VIEW, Permission.RECOVERY_PREVIEW, Permission.RECOVERY_APPROVE, Permission.AUDIT_VIEW);
    assertThat(Role.RECOVERY_APPROVER.grants(Permission.INVENTORY_OPERATE)).as("separation of duties").isFalse();
    assertThat(Role.ADMINISTRATOR.permissions()).containsExactlyInAnyOrder(Permission.values());
  }

  @Test
  void membershipInOneOrganizationGrantsNothingInAnother() {
    var orgA = newOrganization();
    var orgB = newOrganization();
    var adminOfA = memberOf(orgA, Role.ADMINISTRATOR);
    assertThat(access.authorize(adminOfA.identity(), orgA.organizationId(), Permission.MEMBERS_MANAGE)).isNotNull();
    assertDenied(adminOfA, orgB.organizationId(), Permission.INVENTORY_VIEW, AccessDenial.NOT_A_MEMBER);
  }

  @Test
  void aViewerCannotGrantThemselvesOrOthersAnything() {
    var org = newOrganization();
    var viewer = memberOf(org, Role.VIEWER);
    var other = person();
    var viewerAccess = access.authorize(viewer.identity(), org.organizationId(), Permission.INVENTORY_VIEW);
    assertThatThrownBy(() -> memberships.changeRole(viewerAccess, viewer.userId(), Role.ADMINISTRATOR)).isInstanceOf(AccessDeniedException.class);
    assertThatThrownBy(() -> memberships.addMember(viewerAccess, other.userId(), Role.ADMINISTRATOR)).isInstanceOf(AccessDeniedException.class);
    assertThatThrownBy(() -> memberships.setStatus(viewerAccess, viewer.userId(), MembershipStatus.ACTIVE)).isInstanceOf(AccessDeniedException.class);
    assertThat(access.authorize(viewer.identity(), org.organizationId(), Permission.INVENTORY_VIEW).role()).isEqualTo(Role.VIEWER);
  }

  @Test
  void anOperatorAndAnApproverCannotEscalateEither() {
    var org = newOrganization();
    for (Role role : new Role[] {Role.OPERATOR, Role.RECOVERY_APPROVER}) {
      var p = memberOf(org, role);
      var a = access.authorize(p.identity(), org.organizationId(), Permission.INVENTORY_VIEW);
      assertThatThrownBy(() -> memberships.changeRole(a, p.userId(), Role.ADMINISTRATOR)).isInstanceOf(AccessDeniedException.class);
    }
  }

  @Test
  void anAdministratorOfOneOrganizationCannotChangeAnotherOrganizationsMembers() {
    var orgA = newOrganization();
    var orgB = newOrganization();
    var adminA = memberOf(orgA, Role.ADMINISTRATOR);
    var victimInB = memberOf(orgB, Role.VIEWER);
    var adminAccess = access.authorize(adminA.identity(), orgA.organizationId(), Permission.MEMBERS_MANAGE);
    assertThatThrownBy(() -> memberships.changeRole(adminAccess, victimInB.userId(), Role.ADMINISTRATOR))
        .isInstanceOf(MembershipService.MembershipChangeException.class);
    assertThatThrownBy(() -> memberships.setStatus(adminAccess, victimInB.userId(), MembershipStatus.REMOVED))
        .isInstanceOf(MembershipService.MembershipChangeException.class);
    assertThat(access.authorize(victimInB.identity(), orgB.organizationId(), Permission.INVENTORY_VIEW).role()).isEqualTo(Role.VIEWER);
  }

  @Test
  void anAdministratorCanAddMembersAndChangeRolesButTheLastAdministratorStays() {
    var org = newOrganization();
    var admin = memberOf(org, Role.ADMINISTRATOR);
    var newcomer = person();
    var adminAccess = access.authorize(admin.identity(), org.organizationId(), Permission.MEMBERS_MANAGE);
    memberships.addMember(adminAccess, newcomer.userId(), Role.VIEWER);
    assertThatThrownBy(() -> memberships.addMember(adminAccess, newcomer.userId(), Role.OPERATOR)).isInstanceOf(MembershipService.MembershipChangeException.class);
    memberships.changeRole(adminAccess, newcomer.userId(), Role.OPERATOR);
    assertThat(access.authorize(newcomer.identity(), org.organizationId(), Permission.INVENTORY_OPERATE).role()).isEqualTo(Role.OPERATOR);
    assertThatThrownBy(() -> memberships.changeRole(adminAccess, admin.userId(), Role.VIEWER)).isInstanceOf(MembershipService.MembershipChangeException.class);
    assertThatThrownBy(() -> memberships.setStatus(adminAccess, admin.userId(), MembershipStatus.REMOVED)).isInstanceOf(MembershipService.MembershipChangeException.class);
    memberships.changeRole(adminAccess, newcomer.userId(), Role.ADMINISTRATOR);
    memberships.changeRole(adminAccess, admin.userId(), Role.VIEWER);
  }

  @Test
  void aRoleChangeTakesEffectOnTheNextCheck() {
    var org = newOrganization();
    var admin = memberOf(org, Role.ADMINISTRATOR);
    var member = memberOf(org, Role.OPERATOR);
    var adminAccess = access.authorize(admin.identity(), org.organizationId(), Permission.MEMBERS_MANAGE);
    memberships.changeRole(adminAccess, member.userId(), Role.VIEWER);
    assertDenied(member, org.organizationId(), Permission.INVENTORY_OPERATE, AccessDenial.INSUFFICIENT_PERMISSION);
  }

  // ---- database rules ----

  @Test
  void theDatabaseRefusesBadRolesStatusesAndDuplicates() {
    var org = newOrganization();
    var p = person();
    assertThatThrownBy(() -> asOwner("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + p.userId() + "', 'superuser')"))
        .hasMessageContaining("organization_membership_role");
    assertThatThrownBy(() -> asOwner("insert into organization_membership (id, organization_id, user_id, role, status) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + p.userId() + "', 'viewer', 'maybe')"))
        .hasMessageContaining("organization_membership_status");
    asOwnerUnchecked("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + p.userId() + "', 'viewer')");
    assertThatThrownBy(() -> asOwner("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + p.userId() + "', 'operator')"))
        .hasMessageContaining("organization_membership_one_per_user");
  }

  @Test
  void membershipsAndIdentitiesReferenceRealRows() {
    var org = newOrganization();
    assertThatThrownBy(() -> asOwner("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + UUID.randomUUID() + "', 'viewer')"))
        .hasMessageContaining("violates foreign key");
    assertThatThrownBy(() -> asOwner("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + UUID.randomUUID() + "', '" + person().userId() + "', 'viewer')"))
        .hasMessageContaining("violates foreign key");
    assertThatThrownBy(() -> asOwner("insert into external_identity (issuer, subject, user_id) values ('" + TestIdp.ISSUER + "', 'x', '" + UUID.randomUUID() + "')"))
        .hasMessageContaining("violates foreign key");
  }

  @Test
  void aProviderIdentityIsUniqueAndIsNeverRekeyed() {
    var p = person();
    String subject = jdbc.sql("select subject from external_identity where user_id = ?").param(p.userId()).query(String.class).single();
    assertThatThrownBy(() -> asOwner("insert into external_identity (issuer, subject, user_id) values ('" + TestIdp.ISSUER + "', '" + subject + "', '" + bareUser() + "')"))
        .hasMessageContaining("external_identity_pkey");
    assertThatThrownBy(() -> asOwner("update external_identity set subject = 'someone-else' where user_id = '" + p.userId() + "'")).hasMessageContaining("immutable");
    assertThatThrownBy(() -> asOwner("update external_identity set user_id = '" + person().userId() + "' where user_id = '" + p.userId() + "'")).hasMessageContaining("immutable");
    var org = newOrganization();
    asOwnerUnchecked("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + p.userId() + "', 'viewer')");
    assertThatThrownBy(() -> asOwner("update organization_membership set user_id = '" + person().userId() + "' where organization_id = '" + org.organizationId() + "'")).hasMessageContaining("immutable");
    assertThatThrownBy(() -> asOwner("update organization_membership set organization_id = '" + newOrganization().organizationId() + "' where user_id = '" + p.userId() + "' and organization_id = '" + org.organizationId() + "'"))
        .hasMessageContaining("immutable");
  }

  @Test
  void eachUserHasOnePersonalWorkspaceAndEachWorkspaceOneOwner() {
    var p = person();
    var org = newOrganization();
    assertThatThrownBy(() -> asOwner("insert into personal_organization (user_id, organization_id) values ('" + p.userId() + "', '" + org.organizationId() + "')"))
        .hasMessageContaining("personal_organization_pkey");
    UUID existing = jdbc.sql("select organization_id from personal_organization where user_id = ?").param(p.userId()).query(UUID.class).single();
    assertThatThrownBy(() -> asOwner("insert into personal_organization (user_id, organization_id) values ('" + bareUser() + "', '" + existing + "')"))
        .hasMessageContaining("personal_organization_organization_id_key");
  }

  @Test
  void theRuntimeLoginCannotDeleteIdentityRecords() {
    for (String table : new String[] {"app_user", "external_identity", "organization_membership", "personal_organization"}) {
      assertThat(jdbc.sql("select has_table_privilege('rewind_runtime', ?, 'DELETE')").param(table).query(Boolean.class).single()).as(table + " delete").isFalse();
      assertThat(jdbc.sql("select has_table_privilege('rewind_runtime', ?, 'TRUNCATE')").param(table).query(Boolean.class).single()).as(table + " truncate").isFalse();
    }
    assertPermissionDenied(() -> jdbc.sql("delete from organization_membership").update());
    assertPermissionDenied(() -> jdbc.sql("update personal_organization set organization_id = organization_id").update());
  }
}
