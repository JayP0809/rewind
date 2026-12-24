package dev.rewind.support;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** Helpers for real concurrent tests: separate threads, separate connections, bounded waits. */
public final class Concurrency {

  private Concurrency() {}

  /** What one concurrent call produced: a value or the exception it threw, and how long it took. */
  public record Result<T>(T value, RuntimeException error, long nanos) {
    public boolean ok() {
      return error == null;
    }
  }

  /**
   * Starts every task on its own thread, releases them together through a barrier and waits at
   * most 30 seconds for all of them.
   */
  public static <T> List<Result<T>> race(List<Callable<T>> tasks) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(tasks.size());
    CyclicBarrier start = new CyclicBarrier(tasks.size());
    try {
      List<Future<Result<T>>> futures = new ArrayList<>();
      for (Callable<T> task : tasks) {
        futures.add(pool.submit(() -> {
          start.await(10, TimeUnit.SECONDS);
          long t0 = System.nanoTime();
          try {
            return new Result<>(task.call(), null, System.nanoTime() - t0);
          } catch (RuntimeException e) {
            return new Result<T>(null, e, System.nanoTime() - t0);
          }
        }));
      }
      List<Result<T>> out = new ArrayList<>();
      for (Future<Result<T>> f : futures) out.add(f.get(30, TimeUnit.SECONDS));
      return out;
    } finally {
      pool.shutdownNow();
    }
  }

  /** Runs a task on its own thread. */
  public static <T> Future<Result<T>> start(ExecutorService pool, Callable<T> task) {
    return pool.submit(() -> {
      long t0 = System.nanoTime();
      try {
        return new Result<>(task.call(), null, System.nanoTime() - t0);
      } catch (RuntimeException e) {
        return new Result<T>(null, e, System.nanoTime() - t0);
      }
    });
  }

  /**
   * Waits (bounded) until at least {@code n} sessions of the runtime login are blocked on a
   * lock in PostgreSQL: proof that a transaction is really waiting, not merely scheduled later.
   */
  public static void awaitLockWaiters(int n) throws Exception {
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(8);
    try (Connection c = SharedPostgres.owner(); Statement st = c.createStatement()) {
      while (System.nanoTime() < deadline) {
        try (ResultSet rs = st.executeQuery("select count(*) from pg_stat_activity where usename = '" + SharedPostgres.APP_USER
            + "' and wait_event_type = 'Lock'")) {
          rs.next();
          if (rs.getInt(1) >= n) return;
        }
        Thread.onSpinWait();
        TimeUnit.MILLISECONDS.sleep(5);
      }
    }
    throw new AssertionError("fewer than " + n + " sessions were ever blocked on a lock");
  }

  public static String millis(long nanos) {
    return String.format(java.util.Locale.ROOT, "%.1f", nanos / 1e6);
  }
}
