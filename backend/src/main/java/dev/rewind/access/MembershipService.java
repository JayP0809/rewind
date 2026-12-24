package dev.rewind.access;

import dev.rewind.platform.config.RequiresDatabase;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The smallest membership administration that makes the role model testable: add a member,
 * change a role or status. It is internal (no HTTP endpoint) and every method
 * needs an {@link OrganizationAccess} holding {@link Permission#MEMBERS_MANAGE}, which is bound
 * to one organization, so an administrator can never touch another organization's members. The
 * last active administrator cannot be demoted, suspended or removed.
 */
@Service
@RequiresDatabase
public class MembershipService {

  private final JdbcClient jdbc;

  public MembershipService(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Thrown when a membership change is not valid (unknown member, duplicate, last administrator). */
  public static class MembershipChangeException extends RuntimeException {
    public MembershipChangeException(String message) {
      super(message);
    }
  }

  @Transactional
  public void addMember(OrganizationAccess by, UUID userId, Role role) {
    by.require(Permission.MEMBERS_MANAGE);
    try {
      jdbc.sql("insert into organization_membership (id, organization_id, user_id, role, status) values (?, ?, ?, ?, 'active')")
          .params(UUID.randomUUID(), by.organization().organizationId(), userId, role.dbValue()).update();
    } catch (DuplicateKeyException e) {
      throw new MembershipChangeException("That user already has a membership here.");
    } catch (org.springframework.dao.DataIntegrityViolationException e) {
      throw new MembershipChangeException("Unknown user.");
    }
  }

  @Transactional
  public void changeRole(OrganizationAccess by, UUID userId, Role role) {
    by.require(Permission.MEMBERS_MANAGE);
    lockAdministrators(by);
    guardLastAdministrator(by, userId, role == Role.ADMINISTRATOR);
    update(by, userId, "update organization_membership set role = ? where organization_id = ? and user_id = ?", role.dbValue());
  }

  @Transactional
  public void setStatus(OrganizationAccess by, UUID userId, MembershipStatus status) {
    by.require(Permission.MEMBERS_MANAGE);
    lockAdministrators(by);
    guardLastAdministrator(by, userId, status == MembershipStatus.ACTIVE);
    update(by, userId, "update organization_membership set status = ? where organization_id = ? and user_id = ?", status.dbValue());
  }

  private void update(OrganizationAccess by, UUID userId, String sql, String value) {
    int n = jdbc.sql(sql).params(value, by.organization().organizationId(), userId).update();
    if (n == 0) throw new MembershipChangeException("Unknown member.");
  }

  /** Serializes administrator changes within the organization so two admins cannot both leave. */
  private void lockAdministrators(OrganizationAccess by) {
    jdbc.sql("select id from organization_membership where organization_id = ? and role = 'administrator' and status = 'active' for update")
        .param(by.organization().organizationId()).query(UUID.class).list();
  }

  private void guardLastAdministrator(OrganizationAccess by, UUID userId, boolean staysAdministrator) {
    if (staysAdministrator) return;
    long others = jdbc.sql("select count(*) from organization_membership where organization_id = ? and role = 'administrator' and status = 'active' and user_id <> ?")
        .params(by.organization().organizationId(), userId).query(Long.class).single();
    boolean targetIsActiveAdmin = jdbc.sql("select count(*) from organization_membership where organization_id = ? and user_id = ? and role = 'administrator' and status = 'active'")
        .params(by.organization().organizationId(), userId).query(Long.class).single() > 0;
    if (targetIsActiveAdmin && others == 0) throw new MembershipChangeException("An organization must keep at least one active administrator.");
  }
}
