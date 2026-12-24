package dev.rewind.access;

import java.util.EnumSet;
import java.util.Locale;
import java.util.Set;

/**
 * The four roles of a Rewind organization and exactly what each grants. This table is the single
 * definition of access; the database stores only the role name.
 *
 * <p>Separation of duties: the recovery approver can review and approve a correction but cannot
 * record movements, so the person who caused a problem is not the only person who can fix it. An
 * administrator holds every permission.
 */
public enum Role {
  VIEWER("viewer", EnumSet.of(Permission.INVENTORY_VIEW)),
  OPERATOR("operator", EnumSet.of(Permission.INVENTORY_VIEW, Permission.INVENTORY_OPERATE, Permission.RECOVERY_PREVIEW)),
  RECOVERY_APPROVER("recovery_approver",
      EnumSet.of(Permission.INVENTORY_VIEW, Permission.RECOVERY_PREVIEW, Permission.RECOVERY_APPROVE, Permission.AUDIT_VIEW)),
  ADMINISTRATOR("administrator", EnumSet.allOf(Permission.class));

  private final String dbValue;
  private final Set<Permission> permissions;

  Role(String dbValue, Set<Permission> permissions) {
    this.dbValue = dbValue;
    this.permissions = Set.copyOf(permissions);
  }

  public String dbValue() {
    return dbValue;
  }

  public Set<Permission> permissions() {
    return permissions;
  }

  public boolean grants(Permission permission) {
    return permissions.contains(permission);
  }

  public static Role fromDb(String value) {
    for (Role r : values()) if (r.dbValue.equals(value)) return r;
    throw new IllegalArgumentException("Unknown role: " + value.toLowerCase(Locale.ROOT));
  }
}
