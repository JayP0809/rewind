package dev.rewind.starter;

import dev.rewind.access.AccessDenial;
import dev.rewind.access.AccessDeniedException;
import dev.rewind.access.MembershipGuard;
import dev.rewind.access.OrganizationAccess;
import dev.rewind.access.Permission;
import dev.rewind.devdata.DevDataSeeder;
import dev.rewind.devdata.LedgerFixture;
import dev.rewind.ledger.StreamLock;
import dev.rewind.operation.AuditLog;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.OperationRunner;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.RejectionRecorder;
import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.platform.limits.LimitProperties;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Loads the fictional Acme Logistics starter data into a person's own, empty personal workspace.
 *
 * <p>Explicit (nothing loads it on sign-in), authorized (the caller's own personal workspace
 * only, which the database also enforces), idempotent (a second call changes nothing),
 * all-or-nothing (one transaction under the workspace's stream lock), audited, and bounded (one
 * fixed dataset, once per workspace, up to a server-wide number of workspaces). It copies only
 * the packaged fictional fixture; no other organization's data is read.
 */
@Service
@RequiresDatabase
public class StarterDatasetService {

  public static final String DATASET = "acme-logistics.v1";
  private static final String OPERATION = "workspace.load_starter_dataset";

  /** {@code loaded} false with null fields means this workspace has not loaded the data. */
  public record Status(boolean loaded, String dataset, Integer events, Instant loadedAt) {}

  public record Result(Status status, boolean created) {}

  private final JdbcClient jdbc;
  private final StreamLock streamLock;
  private final DevDataSeeder seeder;
  private final AuditLog audit;
  private final RejectionRecorder rejections;
  private final TransactionTemplate tx;
  private final MembershipGuard guard;
  private final int maxWorkspaces;

  StarterDatasetService(JdbcClient jdbc, StreamLock streamLock, DevDataSeeder seeder, AuditLog audit, RejectionRecorder rejections,
      PlatformTransactionManager transactions, LimitProperties limits, MembershipGuard guard) {
    this.guard = guard;
    this.jdbc = jdbc;
    this.streamLock = streamLock;
    this.seeder = seeder;
    this.audit = audit;
    this.rejections = rejections;
    this.tx = new TransactionTemplate(transactions);
    this.tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    // About two thousand rows are written one at a time; a small server needs longer than other operations.
    this.tx.setTimeout(120);
    this.maxWorkspaces = limits.maxStarterWorkspaces();
  }

  public Status status(OrganizationAccess access) {
    return find(access).orElse(new Status(false, null, null, null));
  }

  public Result load(OrganizationAccess access) {
    access.require(Permission.WORKSPACE_SETUP);
    OperationContext ctx = OperationContext.of(access);
    try {
      return tx.execute(status -> loadInTransaction(access, ctx));
    } catch (OperationRejectedException e) {
      rejections.record(ctx, OPERATION, e, null, DATASET);
      throw e;
    } catch (AccessDeniedException e) {
      throw e;
    } catch (RuntimeException e) {
      OperationRejectedException mapped = OperationRunner.classify(e);
      rejections.record(ctx, OPERATION, mapped, null, DATASET);
      throw mapped;
    }
  }

  private Result loadInTransaction(OrganizationAccess access, OperationContext ctx) {
    streamLock.lock(access.organization());
    long personal = jdbc.sql("select count(*) from personal_organization where organization_id = ? and user_id = ?")
        .params(access.organization().organizationId(), access.userId()).query(Long.class).single();
    if (personal != 1) throw new AccessDeniedException(AccessDenial.INSUFFICIENT_PERMISSION);

    Optional<Status> existing = find(access);
    if (existing.isPresent()) return new Result(existing.get(), false);

    long rows = jdbc.sql("""
            select (select count(*) from facility where organization_id = :org) + (select count(*) from product where organization_id = :org)
                 + (select count(*) from inventory_event where organization_id = :org)""")
        .param("org", access.organization().organizationId()).query(Long.class).single();
    if (rows > 0) throw new OperationRejectedException(RejectionReason.WORKSPACE_NOT_EMPTY, "The workspace already has data");

    // One at a time across workspaces, so the server-wide budget cannot be overshot.
    jdbc.sql("select pg_advisory_xact_lock(hashtextextended('rewind.starter-budget', 0))").query().listOfRows();
    if (jdbc.sql("select count(*) from starter_dataset").query(Long.class).single() >= maxWorkspaces) {
      throw new OperationRejectedException(RejectionReason.STARTER_CAPACITY, "The starter workspace budget is used up");
    }

    LedgerFixture fixture = LedgerFixture.load();
    seeder.load(access.organization(), fixture);
    int events = fixture.openingBalances().size() + fixture.transactions().size();
    jdbc.sql("insert into starter_dataset (organization_id, dataset, loaded_by, events, correlation_id) values (?, ?, ?, ?, ?)")
        .params(access.organization().organizationId(), DATASET, access.userId(), events, ctx.correlationId()).update();
    audit.append(ctx, AuditLog.Action.STARTER_DATASET_LOADED, null, null, null, null, Map.of("dataset", DATASET, "events", events));
    guard.confirm(access.organization().organizationId(), access.userId(), Permission.WORKSPACE_SETUP);
    return new Result(find(access).orElseThrow(), true);
  }

  private Optional<Status> find(OrganizationAccess access) {
    return jdbc.sql("select dataset, events, loaded_at from starter_dataset where organization_id = ?")
        .param(access.organization().organizationId())
        .query((rs, n) -> new Status(true, rs.getString("dataset"), rs.getInt("events"), dev.rewind.catalog.Sql.instant(rs, "loaded_at")))
        .optional();
  }
}
