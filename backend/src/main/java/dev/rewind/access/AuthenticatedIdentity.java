package dev.rewind.access;

import java.util.Objects;
import org.springframework.security.oauth2.jwt.Jwt;

/**
 * Who the identity provider says is calling, taken only from a token whose signature, issuer,
 * expiry and authorized party were already verified. The pair (issuer, subject) identifies a
 * person; the email is a mutable display hint and is never used to find or authorize anyone.
 */
public record AuthenticatedIdentity(String issuer, String subject, String email) {

  public AuthenticatedIdentity {
    Objects.requireNonNull(issuer, "issuer");
    Objects.requireNonNull(subject, "subject");
    if (issuer.isBlank() || issuer.length() > 300) throw new IllegalArgumentException("Invalid issuer");
    if (subject.isBlank() || subject.length() > 255) throw new IllegalArgumentException("Invalid subject");
    if (email != null && (email.isBlank() || email.length() > 320)) email = null;
  }

  /** A SHA-256 of issuer and subject: enough to count or group a person without storing who they are. */
  public String fingerprint() {
    try {
      byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest((issuer + "|" + subject).getBytes(java.nio.charset.StandardCharsets.UTF_8));
      return java.util.HexFormat.of().formatHex(digest);
    } catch (java.security.NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  /** Builds an identity from an already verified token. */
  public static AuthenticatedIdentity from(Jwt verified) {
    String email = verified.getClaims().get("email") instanceof String s ? s : null;
    return new AuthenticatedIdentity(verified.getClaimAsString("iss"), verified.getSubject(), email);
  }
}
