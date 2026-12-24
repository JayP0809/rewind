package dev.rewind.operation;

import dev.rewind.access.OrganizationAccess;
import dev.rewind.organization.OrganizationContext;
import java.util.Objects;
import java.util.UUID;

/**
 * The trusted context every state-changing operation requires: the organization (only
 * {@code OrganizationService} can create one), the actor, and a server-generated correlation id
 * that ties together the operation's audit, idempotency and rejection records and its logs.
 *
 * <p>This is not itself authorization. Database foreign keys stop cross-organization references.
 * Whether an actor may act in an organization is decided by {@code AccessService} (verified
 * identity, active membership, permission), and {@link #of(OrganizationAccess)} is the only way
 * to turn that decision into a context for a signed-in person.
 */
public record OperationContext(OrganizationContext organization, TrustedActor actor, UUID correlationId) {

  public OperationContext {
    Objects.requireNonNull(organization, "organization");
    Objects.requireNonNull(actor, "actor");
    Objects.requireNonNull(correlationId, "correlationId");
  }

  public static OperationContext of(OrganizationContext organization, TrustedActor actor) {
    return new OperationContext(organization, actor, UUID.randomUUID());
  }

  /** The context of a verified, authorized person. The actor is the application user, never a client-supplied id. */
  public static OperationContext of(OrganizationAccess access) {
    return new OperationContext(access.organization(), TrustedActor.authenticated(access.userId()), UUID.randomUUID());
  }

  public UUID organizationId() {
    return organization.organizationId();
  }
}
