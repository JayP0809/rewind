package dev.rewind.organization;

import java.util.Objects;
import java.util.UUID;

/**
 * The trusted organization a server-side operation acts for. Only {@link OrganizationService}
 * creates one, from data the server looked up itself; for a signed-in person it is derived only
 * after a membership check ({@code AccessService}). An organization identifier sent by a browser is never
 * proof of membership and must never be turned into a context directly.
 */
public final class OrganizationContext {

  private final UUID organizationId;
  private final String slug;

  OrganizationContext(UUID organizationId, String slug) {
    this.organizationId = Objects.requireNonNull(organizationId, "organizationId");
    this.slug = Objects.requireNonNull(slug, "slug");
  }

  public UUID organizationId() {
    return organizationId;
  }

  public String slug() {
    return slug;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof OrganizationContext other && other.organizationId.equals(organizationId);
  }

  @Override
  public int hashCode() {
    return organizationId.hashCode();
  }

  @Override
  public String toString() {
    return "OrganizationContext[" + slug + "]";
  }
}
