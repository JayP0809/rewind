package dev.rewind.operation;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import tools.jackson.databind.json.JsonMapper;

/**
 * Deterministic serialization for fingerprints and digests: JSON with object keys sorted,
 * no whitespace, and only strings, integers, booleans, nulls, lists and maps. Instants become
 * ISO-8601 strings and UUIDs their text form. JSON quoting makes field boundaries unambiguous,
 * unlike joining values with a separator.
 */
public final class Canonical {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  private Canonical() {}

  public static String json(Object value) {
    return JSON.writeValueAsString(normalize(value));
  }

  public static String sha256(String text) {
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }

  public static String digest(Object value) {
    return sha256(json(value));
  }

  /** The fingerprint of a request: its operation, a format version and its fields. */
  public static String fingerprint(String operation, Map<String, ?> fields) {
    Map<String, Object> envelope = new TreeMap<>();
    envelope.put("operation", operation);
    envelope.put("format", 1);
    envelope.put("request", fields);
    return digest(envelope);
  }

  private static Object normalize(Object value) {
    return switch (value) {
      case null -> null;
      case String s -> s;
      case Boolean b -> b;
      case Integer i -> i.longValue();
      case Long l -> l;
      case Short s -> s.longValue();
      case Instant t -> t.toString();
      case UUID u -> u.toString();
      case Enum<?> e -> e.name();
      case Map<?, ?> m -> {
        TreeMap<String, Object> out = new TreeMap<>();
        for (var entry : m.entrySet()) {
          if (!(entry.getKey() instanceof String key)) throw new IllegalArgumentException("Canonical map keys must be strings");
          out.put(key, normalize(entry.getValue()));
        }
        yield out;
      }
      case List<?> list -> {
        List<Object> out = new ArrayList<>(list.size());
        for (Object o : list) out.add(normalize(o));
        yield out;
      }
      default -> throw new IllegalArgumentException("Not canonically serializable: " + value.getClass().getSimpleName());
    };
  }
}
