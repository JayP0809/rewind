package dev.rewind.platform.limits;

import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.platform.config.RequiresDatabase;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Request budgets kept in the database, so restarting the server or running a second
 * instance does not hand anyone a fresh allowance. Used for requests that change something, each
 * of which already needs the database. A window starts with its first request, by the database
 * clock. If the budget cannot be read, the request is refused: nothing is changed unmetered.
 */
@Component
@RequiresDatabase
public class PersistentRateLimiter {

  private static final long PRUNE_EVERY_MILLIS = Duration.ofMinutes(10).toMillis();

  private final JdbcClient jdbc;
  private final AtomicLong nextPrune = new AtomicLong();

  public PersistentRateLimiter(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Counts one request, or throws when the bucket already used its limit in the current window. */
  public void acquire(String bucket, int limit, Duration length) {
    record Window(int used, long secondsLeft) {}
    Window window;
    try {
      prune();
      window = jdbc.sql("""
              insert into rate_limit_counter as c (bucket, ends_at, used)
              values (:bucket, statement_timestamp() + make_interval(secs => :seconds), 1)
              on conflict (bucket) do update set
                used = case when c.ends_at <= statement_timestamp() then 1 else least(c.used + 1, :ceiling) end,
                ends_at = case when c.ends_at <= statement_timestamp() then excluded.ends_at else c.ends_at end
              returning used, ceil(extract(epoch from (ends_at - statement_timestamp())))::bigint as seconds_left""")
          .param("bucket", bucket).param("seconds", (double) length.toSeconds()).param("ceiling", limit + 1)
          .query((rs, n) -> new Window(rs.getInt("used"), rs.getLong("seconds_left"))).single();
    } catch (DataAccessException e) {
      throw new OperationRejectedException(RejectionReason.DATABASE_FAILURE, "The request budget could not be checked");
    }
    if (window.used() > limit) throw new RateLimitedException(window.secondsLeft());
  }

  private void prune() {
    long now = System.currentTimeMillis();
    long due = nextPrune.get();
    if (now >= due && nextPrune.compareAndSet(due, now + PRUNE_EVERY_MILLIS)) {
      jdbc.sql("delete from rate_limit_counter where ends_at < statement_timestamp() - interval '1 day'").update();
    }
  }
}
