package dev.rewind.platform.limits;

import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * Fixed-window request counting in memory. Keys are verified identities only, so their number is
 * bounded by real accounts; finished windows are dropped once the table grows.
 */
@Component
public class RateLimiter {

  private static final int PRUNE_ABOVE = 10_000;

  private record Window(long endsAtMillis, int used) {}

  private final ConcurrentHashMap<String, Window> windows = new ConcurrentHashMap<>();
  private final Clock clock;

  public RateLimiter() {
    this(Clock.systemUTC());
  }

  RateLimiter(Clock clock) {
    this.clock = clock;
  }

  /** Counts one request, or throws when the key already used its limit in the current window. */
  public void acquire(String key, int limit, Duration length) {
    long now = clock.millis();
    if (windows.size() > PRUNE_ABOVE) windows.values().removeIf(w -> w.endsAtMillis() <= now);
    Window window = windows.compute(key, (k, w) -> w == null || w.endsAtMillis() <= now
        ? new Window(now + length.toMillis(), 1)
        : new Window(w.endsAtMillis(), Math.min(w.used() + 1, limit + 1)));
    if (window.used() > limit) throw new RateLimitedException((window.endsAtMillis() - now + 999) / 1000);
  }
}
