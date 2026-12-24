package dev.rewind.operation;

import java.util.Objects;
import java.util.regex.Pattern;

/**
 * Who a server-side operation acts for, as far as the server can vouch for it today.
 *
 * <p>The kinds say where the identity came from: a development operator, a test, the system
 * itself, or an {@code authenticated} person. An authenticated actor can only be
 * created from an {@link dev.rewind.access.OrganizationAccess}, which exists only after the
 * server verified the signed token and an active membership. A caller-supplied string is never
 * turned into an actor.
 */
public final class TrustedActor {

  public enum Kind {
    DEVELOPMENT("development"), TEST("test"), SYSTEM("system"), AUTHENTICATED("authenticated");

    private final String dbValue;

    Kind(String dbValue) {
      this.dbValue = dbValue;
    }

    public String dbValue() {
      return dbValue;
    }
  }

  private static final Pattern ID = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9 ._@-]{0,119}$");

  private final Kind kind;
  private final String id;

  private TrustedActor(Kind kind, String id) {
    this.kind = Objects.requireNonNull(kind, "kind");
    if (id == null || !ID.matcher(id).matches()) throw new IllegalArgumentException("Invalid actor id");
    this.id = id;
  }

  /** An unauthenticated operator of a local development environment. */
  public static TrustedActor development(String id) {
    return new TrustedActor(Kind.DEVELOPMENT, id);
  }

  /** An automated test. */
  public static TrustedActor test(String id) {
    return new TrustedActor(Kind.TEST, id);
  }

  /** The Rewind service itself (for example a scheduled job). */
  public static TrustedActor system(String id) {
    return new TrustedActor(Kind.SYSTEM, id);
  }

  /**
   * A verified, signed-in person acting in an organization where they hold an active membership.
   * Package-private on purpose: the only way to obtain one is {@link OperationContext#of(dev.rewind.access.OrganizationAccess)},
   * which requires proof from the access layer. The id is the application user's UUID, never an
   * email address or a provider subject.
   */
  static TrustedActor authenticated(java.util.UUID userId) {
    return new TrustedActor(Kind.AUTHENTICATED, userId.toString());
  }

  public Kind kind() {
    return kind;
  }

  public String id() {
    return id;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof TrustedActor a && a.kind == kind && a.id.equals(id);
  }

  @Override
  public int hashCode() {
    return Objects.hash(kind, id);
  }

  @Override
  public String toString() {
    return kind.dbValue() + ":" + id;
  }
}
