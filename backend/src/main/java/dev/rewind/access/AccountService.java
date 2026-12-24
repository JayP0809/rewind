package dev.rewind.access;

import dev.rewind.organization.OrganizationContext;
import dev.rewind.organization.OrganizationService;
import dev.rewind.platform.config.RequiresDatabase;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Finds and provisions application accounts from verified identities.
 *
 * <p><b>Provisioning policy.</b> The first time a verified person asks for an account, the server
 * creates an application user, links the provider identity (issuer and subject), creates one new
 * empty personal organization, and makes that person its administrator. Nothing about the
 * request chooses the role or the organization, and the new person gets no access to Acme
 * Logistics, Nordlicht Freight or any other existing organization. Provisioning is idempotent
 * and race-safe: a person has at most one account and one personal organization. A fictional
 * starter dataset is a separate, explicit server operation planned for the API stage; the
 * personal organization starts empty.
 */
@Service
@RequiresDatabase
public class AccountService {

  private final JdbcClient jdbc;
  private final OrganizationService organizations;

  private final int newAccountsPerHour;

  public AccountService(JdbcClient jdbc, OrganizationService organizations, dev.rewind.platform.limits.LimitProperties limits) {
    this.jdbc = jdbc;
    this.organizations = organizations;
    this.newAccountsPerHour = limits.newAccountsPerHour();
  }

  /** The account linked to this provider identity, if any. */
  @Transactional(readOnly = true)
  public Optional<UserAccount> find(AuthenticatedIdentity identity) {
    return jdbc.sql("""
            select u.id, u.status from external_identity e join app_user u on u.id = e.user_id
            where e.issuer = ? and e.subject = ?""")
        .params(identity.issuer(), identity.subject())
        .query((rs, n) -> new UserAccount(rs.getObject("id", UUID.class), "active".equals(rs.getString("status"))))
        .optional();
  }

  /** The result of {@link #provision}: whether this call created the account. */
  public record Provisioned(UserAccount account, boolean created) {}

  /** Creates the account and personal organization on first use; returns the existing account afterwards. */
  @Transactional
  public Provisioned provision(AuthenticatedIdentity identity) {
    // Serialize concurrent first requests of the same person so exactly one account is created.
    jdbc.sql("select pg_advisory_xact_lock(hashtextextended(?, 0))").param(identity.issuer() + "|" + identity.subject()).query().listOfRows();
    Optional<UserAccount> existing = find(identity);
    if (existing.isPresent()) {
      if (identity.email() != null && existing.get().active()) {
        jdbc.sql("update external_identity set email = ? where issuer = ? and subject = ? and email is distinct from ?")
            .params(identity.email(), identity.issuer(), identity.subject(), identity.email()).update();
      }
      return new Provisioned(existing.get(), false);
    }
    requireAccountBudget();
    UUID userId = UUID.randomUUID();
    jdbc.sql("insert into app_user (id) values (?)").param(userId).update();
    jdbc.sql("insert into external_identity (issuer, subject, user_id, email) values (?, ?, ?, ?)")
        .params(identity.issuer(), identity.subject(), userId, identity.email()).update();
    OrganizationContext org = organizations.create("personal-" + UUID.randomUUID().toString().replace("-", ""), "Personal workspace");
    jdbc.sql("insert into personal_organization (user_id, organization_id) values (?, ?)").params(userId, org.organizationId()).update();
    jdbc.sql("insert into organization_membership (id, organization_id, user_id, role, status) values (?, ?, ?, ?, 'active')")
        .params(UUID.randomUUID(), org.organizationId(), userId, Role.ADMINISTRATOR.dbValue()).update();
    return new Provisioned(new UserAccount(userId, true), true);
  }

  /**
   * Bounds how fast new accounts and workspaces can be created, whoever asks: each one is
   * permanent storage. Counted in the database, so it survives restarts.
   */
  private void requireAccountBudget() {
    jdbc.sql("select pg_advisory_xact_lock(hashtextextended('rewind.account-budget', 0))").query().listOfRows();
    long recent = jdbc.sql("select count(*) from app_user where created_at > clock_timestamp() - interval '1 hour'").query(Long.class).single();
    if (recent >= newAccountsPerHour) throw new dev.rewind.platform.limits.RateLimitedException(3600);
  }

  /** The caller's own active memberships. */
  @Transactional(readOnly = true)
  public List<Membership> membershipsOf(UUID userId) {
    return jdbc.sql("""
            select o.id, o.slug, o.display_name, m.role, m.status
            from organization_membership m join organization o on o.id = m.organization_id
            where m.user_id = ? and m.status = 'active' order by o.created_at, o.id""")
        .param(userId)
        .query((rs, n) -> new Membership(rs.getObject("id", UUID.class), rs.getString("slug"), rs.getString("display_name"),
            Role.fromDb(rs.getString("role")), MembershipStatus.fromDb(rs.getString("status"))))
        .list();
  }
}
