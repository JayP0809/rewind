package dev.rewind.monitoring;

import java.time.Duration;

/**
 * The detection rules and their thresholds, in one place. The browser demo states the same ones in
 * {@code src/rewind/security/rules.ts}; a test compares the two.
 *
 * <p>A rule says that something happened often enough, or was large enough, to be worth a look. It
 * never says why, and it is not proof of wrongdoing.
 */
public enum Rule {
  DUPLICATE_ENTRY(Severity.HIGH, 2, null),
  /** At least {@link #LARGE_UNITS} units, or {@link #LARGE_SHARE_PERCENT} percent of the stock held and at least {@link #LARGE_SHARE_UNITS}. */
  LARGE_ADJUSTMENT(Severity.MEDIUM, 1, null),
  REPEATED_WRITE_DOWNS(Severity.MEDIUM, 4, Duration.ofHours(24)),
  OUTSIDER_ATTEMPTS(Severity.HIGH, 3, Duration.ofMinutes(15)),
  FORMER_MEMBER_ATTEMPTS(Severity.MEDIUM, 10, Duration.ofMinutes(15)),
  PERMISSION_ATTEMPTS(Severity.MEDIUM, 5, Duration.ofMinutes(15)),
  REQUEST_FLOOD(Severity.LOW, 20, Duration.ofMinutes(15)),
  CONFLICTING_CHANGES(Severity.MEDIUM, 5, Duration.ofMinutes(10)),
  REUSED_REQUEST_KEY(Severity.MEDIUM, 2, Duration.ofHours(1)),
  ADMIN_ACCESS_GRANTED(Severity.MEDIUM, 1, null),
  UNSUPPORTED_CORRECTION(Severity.LOW, 1, null),
  SELF_APPROVED_CORRECTION(Severity.MEDIUM, 1, null),
  /** About the server, not a workspace: refusals that name no workspace. */
  SIGN_IN_FAILURES(Severity.MEDIUM, 20, Duration.ofMinutes(15)),
  SIGNING_KEYS_DOWN(Severity.HIGH, 1, Duration.ofMinutes(15));

  public enum Severity {
    HIGH, MEDIUM, LOW;

    public String dbValue() {
      return name().toLowerCase(java.util.Locale.ROOT);
    }
  }

  public static final int LARGE_UNITS = 100;
  public static final int LARGE_SHARE_UNITS = 20;
  public static final int LARGE_SHARE_PERCENT = 25;
  /** From this share of the stock held, a large adjustment is urgent. */
  public static final int URGENT_SHARE_PERCENT = 50;

  private final Severity severity;
  private final int threshold;
  private final Duration window;

  Rule(Severity severity, int threshold, Duration window) {
    this.severity = severity;
    this.threshold = threshold;
    this.window = window;
  }

  public Severity severity() {
    return severity;
  }

  public int threshold() {
    return threshold;
  }

  /** The time the threshold must be reached within; null for rules about a single record. */
  public Duration window() {
    return window;
  }
}
