package dev.rewind.platform.events;

import dev.rewind.platform.config.RequiresDatabase;
import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Collects security evidence for security monitoring.
 *
 * <p>Recording never touches the database on the request's thread and never fails a request:
 * events are tallied in memory and written every few seconds. Identical events in the same five
 * minutes share one row, and at most {@value #MAX_PENDING} distinct events wait at once; anything
 * beyond that is counted as an overflow. A crash can lose the last few seconds of tallies.
 *
 * <p>Storage is bounded: at most {@code rewind.security-events.daily-cap} new rows a day.
 * Past that, only rows already there keep counting, and the rest is noted as dropped.
 *
 * <p>Never pass a token, an email address, a network address or request content in here.
 */
@Component
@RequiresDatabase
public class SecurityEvents {

  public enum Category {
    AUTHENTICATION("authentication"), ACCESS("access"), LIMIT("limit"), COLLECTOR("collector");

    private final String dbValue;

    Category(String dbValue) {
      this.dbValue = dbValue;
    }
  }

  static final int MAX_PENDING = 1_000;
  private static final long WINDOW_SECONDS = 300;
  private static final Logger log = LoggerFactory.getLogger(SecurityEvents.class);

  private record Key(Instant window, Category category, String reason, String issuer, String subject, String subjectHash, UUID organization,
      String permission) {}

  private record Tally(int count, Instant first, Instant last) {
    Tally plus(Tally other) {
      return new Tally(count + other.count, first, other.last);
    }
  }

  private final ConcurrentHashMap<Key, Tally> pending = new ConcurrentHashMap<>();
  private final JdbcClient jdbc;
  private final ScheduledExecutorService writer;

  private final int dailyCap;

  private final ActivitySignal activity;

  public SecurityEvents(JdbcClient jdbc, @Value("${rewind.security-events.flush-interval:PT5S}") Duration interval,
      @Value("${rewind.security-events.daily-cap:2000}") int dailyCap, ActivitySignal activity) {
    this.activity = activity;
    this.jdbc = jdbc;
    this.dailyCap = dailyCap;
    this.writer = Executors.newSingleThreadScheduledExecutor(Thread.ofPlatform().daemon().name("security-events").factory());
    writer.scheduleWithFixedDelay(this::flush, interval.toMillis(), interval.toMillis(), TimeUnit.MILLISECONDS);
  }

  /**
   * @param issuer the verified identity's issuer, or null when nobody was verified
   * @param subject the verified identity's subject, or null
   * @param subjectHash SHA-256 of the two, or null; only the hash is stored
   * @param organization the organization the request named, if any; stored only if it exists
   */
  public void record(Category category, String reason, String issuer, String subject, String subjectHash, UUID organization, String permission) {
    Instant now = Instant.now();
    Instant window = Instant.ofEpochSecond(now.getEpochSecond() / WINDOW_SECONDS * WINDOW_SECONDS);
    Key key = new Key(window, category, reason, issuer, subject, subjectHash, organization, permission);
    if (pending.size() >= MAX_PENDING && !pending.containsKey(key)) {
      key = new Key(window, Category.COLLECTOR, "OVERFLOW", null, null, null, null, null);
    }
    pending.merge(key, new Tally(1, now, now), Tally::plus);
  }

  /** Writes what has been tallied. A row that cannot be written is logged and dropped. */
  public synchronized void flush() {
    for (Key key : pending.keySet()) {
      Tally tally = pending.remove(key);
      if (tally == null) continue;
      try {
        write(key, tally);
        activity.mark();
      } catch (RuntimeException e) {
        log.warn("could not record a security event category={} reason={} count={} failure={}", key.category().dbValue, key.reason(), tally.count(),
            e.getClass().getSimpleName());
      }
    }
  }

  private void write(Key key, Tally tally) {
    if (insert(key, tally, true) == 0) {
      // Today's rows are used up and this would be a new one: say so once per window, and no more.
      insert(new Key(key.window(), Category.COLLECTOR, "STORAGE_FULL", null, null, null, null, null), tally, false);
    }
  }

  private int insert(Key key, Tally tally, boolean capped) {
    return jdbc.sql("""
            insert into security_event as e (window_start, bucket, category, reason, subject_hash, user_id, organization_id, permission, occurrences,
                                             first_seen_at, last_seen_at)
            select :window,
                    concat_ws('|', cast(:category as text), cast(:reason as text), coalesce(cast(:hash as text), ''),
                              coalesce((select id::text from organization where id = cast(:org as uuid)), ''), coalesce(cast(:permission as text), '')),
                    :category, :reason, :hash,
                    (select user_id from external_identity where issuer = cast(:issuer as text) and subject = cast(:subject as text)),
                    (select id from organization where id = cast(:org as uuid)), :permission, :count, :first, :last
            where not :capped
               or (select count(*) from security_event where category <> 'account'
                   and window_start >= date_trunc('day', cast(:window as timestamptz), 'UTC')) < :cap
               or exists (select 1 from security_event x where x.window_start = :window and x.bucket = concat_ws('|', cast(:category as text),
                    cast(:reason as text), coalesce(cast(:hash as text), ''),
                    coalesce((select id::text from organization where id = cast(:org as uuid)), ''), coalesce(cast(:permission as text), '')))
            on conflict (window_start, bucket)
            do update set occurrences = e.occurrences + excluded.occurrences, last_seen_at = greatest(e.last_seen_at, excluded.last_seen_at)""")
        .param("window", key.window().atOffset(ZoneOffset.UTC)).param("category", key.category().dbValue).param("reason", key.reason())
        .param("hash", key.subjectHash()).param("org", key.organization()).param("permission", key.permission())
        .param("issuer", key.issuer()).param("subject", key.subject()).param("count", tally.count())
        .param("first", tally.first().atOffset(ZoneOffset.UTC)).param("last", tally.last().atOffset(ZoneOffset.UTC))
        .param("capped", capped).param("cap", dailyCap)
        .update();
  }

  @PreDestroy
  void close() {
    writer.shutdown();
    flush();
  }
}
