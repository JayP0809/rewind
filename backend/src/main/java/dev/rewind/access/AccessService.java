package dev.rewind.access;

import dev.rewind.organization.OrganizationContext;
import dev.rewind.organization.OrganizationService;
import dev.rewind.platform.config.RequiresDatabase;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Decides whether a verified identity may act in an organization. A valid sign-in alone grants
 * nothing: the person needs an account, an active account, an active membership in that
 * organization and a role that grants the permission. The decision is made on every request from
 * the database (never cached), so a suspended membership stops working on the next request.
 * Whatever the reason, the caller is told the same thing (see {@link AccessDenial}).
 */
@Service
@RequiresDatabase
public class AccessService {

  private static final Logger log = LoggerFactory.getLogger(AccessService.class);

  private final JdbcClient jdbc;
  private final OrganizationService organizations;

  public AccessService(JdbcClient jdbc, OrganizationService organizations) {
    this.jdbc = jdbc;
    this.organizations = organizations;
  }

  private record Row(UUID userId, String userStatus, String role, String membershipStatus) {}

  /** Returns proof of access, or throws {@link AccessDeniedException}. */
  @Transactional(readOnly = true)
  public OrganizationAccess authorize(AuthenticatedIdentity identity, UUID organizationId, Permission required) {
    Row row = jdbc.sql("""
            select u.id as user_id, u.status as user_status, m.role as role, m.status as membership_status
            from external_identity e
            join app_user u on u.id = e.user_id
            left join organization_membership m on m.user_id = u.id and m.organization_id = ?
            where e.issuer = ? and e.subject = ?""")
        .params(organizationId, identity.issuer(), identity.subject())
        .query((rs, n) -> new Row(rs.getObject("user_id", UUID.class), rs.getString("user_status"), rs.getString("role"), rs.getString("membership_status")))
        .optional().orElseThrow(() -> deny(AccessDenial.UNKNOWN_ACCOUNT, organizationId));
    if (!"active".equals(row.userStatus())) throw deny(AccessDenial.ACCOUNT_DISABLED, organizationId);
    if (row.role() == null) throw deny(AccessDenial.NOT_A_MEMBER, organizationId);
    if (!"active".equals(row.membershipStatus())) throw deny(AccessDenial.MEMBERSHIP_INACTIVE, organizationId);
    Role role = Role.fromDb(row.role());
    if (!role.grants(required)) throw deny(AccessDenial.INSUFFICIENT_PERMISSION, organizationId);
    OrganizationContext org = organizations.findById(organizationId).orElseThrow(() -> deny(AccessDenial.NOT_A_MEMBER, organizationId));
    return new OrganizationAccess(row.userId(), org, role);
  }

  private static AccessDeniedException deny(AccessDenial reason, UUID organizationId) {
    log.info("Access denied: {} (organization {})", reason, organizationId);
    return new AccessDeniedException(reason);
  }
}
