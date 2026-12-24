package dev.rewind.access;

import static dev.rewind.ledger.EventType.SALE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.inventory.InventoryOperations;
import dev.rewind.inventory.MovementCommand;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.TrustedActor;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.AuthTestBase;
import dev.rewind.support.TestIdp;
import java.lang.reflect.Modifier;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * An authenticated actor exists only as the result of a verified identity plus an active
 * membership, and the operation guarantees (audit, idempotency actor binding, rejections) keep
 * working with it.
 */
class TrustedActorResolutionTest extends AuthTestBase {

  @Autowired AccountService accounts;
  @Autowired AccessService access;
  @Autowired InventoryOperations operations;
  @Autowired InventoryProjection projection;
  @Autowired AuditLog audit;

  private UUID userIn(OrganizationContext org, AuthenticatedIdentity identity, Role role) throws Exception {
    UUID id = accounts.provision(identity).account().id();
    asOwner("insert into organization_membership (id, organization_id, user_id, role) values ('" + UUID.randomUUID() + "', '" + org.organizationId() + "', '" + id + "', '" + role.dbValue() + "')");
    return id;
  }

  private static AuthenticatedIdentity newIdentity() {
    return new AuthenticatedIdentity(TestIdp.ISSUER, TestIdp.newSubject(), null);
  }

  private long version(OrganizationContext org) {
    return projection.balances(org, InventoryScope.of(BEAMS)).getFirst().lastSequence();
  }

  private static MovementCommand sale(String key, String id, long expectedVersion) {
    return new MovementCommand(key, id, SALE, BEAMS, -5, "SO-" + id, "Fictional customer", expectedVersion);
  }

  @Test
  void theActorIsTheVerifiedUserNeverAClientSuppliedName() throws Exception {
    OrganizationContext org = duplicateIncident();
    var identity = newIdentity();
    UUID userId = userIn(org, identity, Role.OPERATOR);
    var granted = access.authorize(identity, org.organizationId(), Permission.INVENTORY_OPERATE);
    var ctx = OperationContext.of(granted);
    assertThat(ctx.actor().kind()).isEqualTo(TrustedActor.Kind.AUTHENTICATED);
    assertThat(ctx.actor().id()).isEqualTo(userId.toString());
    assertThat(ctx.organization()).isEqualTo(org);

    var out = operations.executeMovement(ctx, sale("auth-key-0001", "TX-95001", version(org)));
    assertThat(out.balanceAfter()).isEqualTo(303);
    assertThat(audit.entries(org)).singleElement().satisfies(a -> {
      assertThat(a.actorKind()).isEqualTo("authenticated");
      assertThat(a.actorId()).isEqualTo(userId.toString());
      assertThat(a.correlationId()).isEqualTo(ctx.correlationId());
    });
    assertThat(store.find(org, "TX-95001").orElseThrow().reportedActor()).isEqualTo("authenticated:" + userId);
  }

  @Test
  void idempotencyIsBoundToTheAuthenticatedUser() throws Exception {
    OrganizationContext org = duplicateIncident();
    var mine = newIdentity();
    var theirs = newIdentity();
    userIn(org, mine, Role.OPERATOR);
    userIn(org, theirs, Role.OPERATOR);
    long v0 = version(org);
    var first = operations.executeMovement(OperationContext.of(access.authorize(mine, org.organizationId(), Permission.INVENTORY_OPERATE)), sale("auth-key-0002", "TX-95002", v0));
    var retry = operations.executeMovement(OperationContext.of(access.authorize(mine, org.organizationId(), Permission.INVENTORY_OPERATE)), sale("auth-key-0002", "TX-95002", v0));
    assertThat(retry.replayed()).isTrue();
    assertThat(retry.sequence()).isEqualTo(first.sequence());
    assertThatThrownBy(() -> operations.executeMovement(OperationContext.of(access.authorize(theirs, org.organizationId(), Permission.INVENTORY_OPERATE)), sale("auth-key-0002", "TX-95002", v0)))
        .isInstanceOfSatisfying(OperationRejectedException.class, e -> assertThat(e.reason()).isEqualTo(RejectionReason.IDEMPOTENCY_CONFLICT));
  }

  @Test
  void aRejectedOperationLeavesEvidenceNamingTheAuthenticatedUser() throws Exception {
    OrganizationContext org = duplicateIncident();
    var identity = newIdentity();
    UUID userId = userIn(org, identity, Role.OPERATOR);
    long v0 = version(org);
    operations.executeMovement(OperationContext.of(access.authorize(identity, org.organizationId(), Permission.INVENTORY_OPERATE)), sale("auth-key-0003", "TX-95003", v0));
    var ctx = OperationContext.of(access.authorize(identity, org.organizationId(), Permission.INVENTORY_OPERATE));
    assertThatThrownBy(() -> operations.executeMovement(ctx, sale("auth-key-0004", "TX-95004", v0)))
        .isInstanceOfSatisfying(OperationRejectedException.class, e -> assertThat(e.reason()).isEqualTo(RejectionReason.VERSION_CONFLICT));
    assertThat(jdbc.sql("select count(*) from operation_rejection where organization_id = ? and actor_kind = 'authenticated' and actor_id = ?")
        .params(org.organizationId(), userId.toString()).query(Long.class).single()).isEqualTo(1);
  }

  @Test
  void anAuthenticatedActorCannotBeBuiltByHandOrForAnotherOrganization() throws Exception {
    // No public way to make an authenticated actor or an access proof.
    assertThat(java.util.Arrays.stream(TrustedActor.class.getDeclaredMethods()).filter(m -> m.getName().equals("authenticated")).allMatch(m -> !Modifier.isPublic(m.getModifiers()))).isTrue();
    assertThat(OrganizationAccess.class.getDeclaredConstructors()).allMatch(c -> !Modifier.isPublic(c.getModifiers()));
    assertThatThrownBy(() -> TrustedActor.class.getMethod("authenticated", UUID.class)).isInstanceOf(NoSuchMethodException.class);

    // Access to one organization yields a context for that organization only.
    OrganizationContext orgA = newOrganization();
    OrganizationContext orgB = newOrganization();
    var identity = newIdentity();
    userIn(orgA, identity, Role.ADMINISTRATOR);
    var ctx = OperationContext.of(access.authorize(identity, orgA.organizationId(), Permission.INVENTORY_VIEW));
    assertThat(ctx.organizationId()).isEqualTo(orgA.organizationId()).isNotEqualTo(orgB.organizationId());
    assertThatThrownBy(() -> access.authorize(identity, orgB.organizationId(), Permission.INVENTORY_VIEW)).isInstanceOf(AccessDeniedException.class);
  }
}
