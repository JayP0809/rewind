package dev.rewind.access;

import dev.rewind.organization.OrganizationContext;
import java.util.Set;
import java.util.UUID;

/**
 * Proof that a verified person holds an active membership in one organization, with the role it
 * grants. Only {@link AccessService} can create one (the constructor is package-private), so
 * holding an instance means the server checked the account, the membership and its status.
 *
 * <p>It is the only thing from which an authenticated operation context is built
 * ({@code OperationContext.of(OrganizationAccess)}), which is how audit records, idempotency
 * records and rejections come to name a real, verified actor.
 */
public final class OrganizationAccess {

  private final UUID userId;
  private final OrganizationContext organization;
  private final Role role;

  OrganizationAccess(UUID userId, OrganizationContext organization, Role role) {
    this.userId = userId;
    this.organization = organization;
    this.role = role;
  }

  public UUID userId() {
    return userId;
  }

  public OrganizationContext organization() {
    return organization;
  }

  public Role role() {
    return role;
  }

  public Set<Permission> permissions() {
    return role.permissions();
  }

  public boolean has(Permission permission) {
    return role.grants(permission);
  }

  /** Throws {@link AccessDeniedException} unless the role grants the permission. */
  public void require(Permission permission) {
    if (!role.grants(permission)) throw new AccessDeniedException(AccessDenial.INSUFFICIENT_PERMISSION);
  }

  @Override
  public String toString() {
    return "OrganizationAccess[" + organization.slug() + ", " + role + "]";
  }
}
