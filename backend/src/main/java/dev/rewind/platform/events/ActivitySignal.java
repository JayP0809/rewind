package dev.rewind.platform.events;

import java.util.concurrent.atomic.AtomicLong;
import org.springframework.stereotype.Component;

/**
 * Says whether this server has done anything that could leave new records since someone last
 * looked. Background work reads it so that an idle server sends the database nothing: a
 * serverless database can then suspend, which matters on a free plan with a monthly compute
 * allowance.
 */
@Component
public class ActivitySignal {

  private final AtomicLong count = new AtomicLong(1); // so that the first check after a start runs

  /** Something may have been written: a change was requested, or security evidence was stored. */
  public void mark() {
    count.incrementAndGet();
  }

  /** Changes whenever {@link #mark} is called. */
  public long current() {
    return count.get();
  }
}
