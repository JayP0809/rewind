package dev.rewind.operation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Unit tests: no database. */
class CanonicalTest {

  @Test
  void keyOrderDoesNotChangeTheFingerprint() {
    Map<String, Object> a = new LinkedHashMap<>();
    a.put("quantity", 86);
    a.put("sku", "SKU-20193");
    Map<String, Object> b = new LinkedHashMap<>();
    b.put("sku", "SKU-20193");
    b.put("quantity", 86);
    assertThat(Canonical.fingerprint("op", a)).isEqualTo(Canonical.fingerprint("op", b));
    assertThat(Canonical.json(a)).isEqualTo("{\"quantity\":86,\"sku\":\"SKU-20193\"}");
  }

  @Test
  void fieldBoundariesAreUnambiguous() {
    // With "|" concatenation both would read "a|b|c".
    assertThat(Canonical.fingerprint("op", Map.of("x", "a|b", "y", "c"))).isNotEqualTo(Canonical.fingerprint("op", Map.of("x", "a", "y", "b|c")));
    assertThat(Canonical.fingerprint("op", Map.of("x", "1"))).as("a string is not a number").isNotEqualTo(Canonical.fingerprint("op", Map.of("x", 1)));
    Map<String, Object> withNull = new LinkedHashMap<>();
    withNull.put("x", null);
    assertThat(Canonical.fingerprint("op", withNull)).as("null is not absent").isNotEqualTo(Canonical.fingerprint("op", Map.of()));
  }

  @Test
  void theOperationIsPartOfTheFingerprint() {
    assertThat(Canonical.fingerprint("recovery.approve", Map.of("k", 1))).isNotEqualTo(Canonical.fingerprint("inventory.record_fact", Map.of("k", 1)));
    assertThat(Canonical.fingerprint("op", Map.of("k", 1))).matches("^[0-9a-f]{64}$");
  }

  @Test
  void supportedTypesSerializeDeterministically() {
    UUID id = UUID.fromString("00000000-0000-0000-0000-000000000001");
    String json = Canonical.json(Map.of("at", Instant.parse("2026-11-30T14:05:03Z"), "id", id, "list", List.of(3, 1, 2), "flag", true, "n", 5L));
    assertThat(json).isEqualTo("{\"at\":\"2026-11-30T14:05:03Z\",\"flag\":true,\"id\":\"00000000-0000-0000-0000-000000000001\",\"list\":[3,1,2],\"n\":5}");
    assertThatThrownBy(() -> Canonical.json(Map.of("x", new Object()))).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Canonical.json(Map.of("x", 1.5))).as("no floating point in fingerprints").isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void idempotencyKeysAndActorsAreValidated() {
    assertThat(IdempotencyKey.require("approve-INC-4471:1")).isEqualTo("approve-INC-4471:1");
    for (String bad : new String[] {null, "short", "has space in it", "x".repeat(129), "semi;colon-key"}) {
      assertThatThrownBy(() -> IdempotencyKey.require(bad)).isInstanceOfSatisfying(OperationRejectedException.class,
          e -> assertThat(e.reason()).isEqualTo(RejectionReason.INVALID_REQUEST));
    }
    assertThat(TrustedActor.development("Demo operator").toString()).isEqualTo("development:Demo operator");
    assertThatThrownBy(() -> TrustedActor.test("")).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> TrustedActor.test("x\ny")).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void onlyContentionAndDatabaseFailuresAreRetryableUnchanged() {
    for (RejectionReason r : RejectionReason.values()) {
      assertThat(r.retryable()).as(r.name()).isEqualTo(r == RejectionReason.DATABASE_CONTENTION || r == RejectionReason.DATABASE_FAILURE);
    }
    assertThat(RejectionReason.CROSS_ORGANIZATION.publicCode()).as("never reveals that the record exists elsewhere").isEqualTo(RejectionReason.NOT_FOUND.publicCode());
  }
}
