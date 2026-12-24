package dev.rewind.ledger;

import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The organization's write lock: its {@code event_stream} row, held until the transaction ends.
 *
 * <p>Lock order (ARCHITECTURE.md, Concurrency): every write path of an organization takes this
 * lock first, before any other row lock, and no path ever holds two organizations' locks. The
 * event insert trigger takes the same row again (re-entrant). So writes of one organization are
 * serialized in commit order, writes of different organizations never wait for each other, and
 * the application's own paths cannot form a lock cycle. Reads never take it.
 */
@Component
@RequiresDatabase
public class StreamLock {

  private final JdbcClient jdbc;
  private final Timer wait;

  public StreamLock(JdbcClient jdbc, MeterRegistry metrics) {
    this.jdbc = jdbc;
    this.wait = Timer.builder("rewind.ledger.lock.wait").description("Time spent waiting for a workspace's write lock").register(metrics);
  }

  /** Locks the stream and returns its latest recorded sequence. */
  @Transactional(propagation = Propagation.MANDATORY)
  public long lock(OrganizationContext org) {
    return wait.record(() -> jdbc.sql("select lock_event_stream(?)").param(org.organizationId()).query(Long.class).single());
  }
}
