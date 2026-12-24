package dev.rewind.access;

import dev.rewind.platform.config.RequiresDatabase;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Confirms, inside the transaction that is about to commit a change, that the person making it
 * still may. Access is first checked when the request arrives; this closes the gap
 * between that check and the commit, so a suspension or role change that has committed is never
 * followed by a write from the person it removed. The row lock keeps a later change waiting until
 * this transaction ends. It takes no other lock and is always taken after the organization's
 * stream lock, which membership changes never take, so it cannot deadlock with them.
 */
@Component
@RequiresDatabase
public class MembershipGuard {

  private final JdbcClient jdbc;

  public MembershipGuard(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Throws {@link AccessDeniedException} unless the person is still an active member whose role grants the permission. */
  public void confirm(UUID organizationId, UUID userId, Permission required) {
    String role = jdbc.sql("""
            select m.role from organization_membership m join app_user u on u.id = m.user_id
            where m.organization_id = ? and m.user_id = ? and m.status = 'active' and u.status = 'active'
            for share""")
        .params(organizationId, userId).query(String.class).optional()
        .orElseThrow(() -> new AccessDeniedException(AccessDenial.MEMBERSHIP_INACTIVE));
    if (!Role.fromDb(role).grants(required)) throw new AccessDeniedException(AccessDenial.INSUFFICIENT_PERMISSION);
  }
}
