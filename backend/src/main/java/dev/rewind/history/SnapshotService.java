package dev.rewind.history;

import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.Sql;
import dev.rewind.ledger.PositionBalance;
import dev.rewind.organization.OrganizationContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Historical snapshots: per-position totals (opening, net change, last sequence, event count)
 * of every event up to a recorded sequence, for the whole organization.
 *
 * <p>Policy: a snapshot exists at every multiple of {@code rewind.snapshots.interval} recorded
 * events ({@link #ensureDue}), plus any created explicitly. Snapshots are derived: each is
 * checked (schema version, sequence, line count, SHA-256 checksum) before every use, an invalid
 * one is skipped in favour of an older one or a full replay, and any can be regenerated from
 * the events. No scheduler is involved.
 */
@Service
@RequiresDatabase
public class SnapshotService {

  public static final int SCHEMA_VERSION = 1;

  private final JdbcClient jdbc;
  private final PositionAggregates aggregates;
  private final long interval;

  public SnapshotService(JdbcClient jdbc, PositionAggregates aggregates, @Value("${rewind.snapshots.interval:1000}") long interval) {
    if (interval < 1) throw new IllegalArgumentException("rewind.snapshots.interval must be positive");
    this.jdbc = jdbc;
    this.aggregates = aggregates;
    this.interval = interval;
  }

  public record SnapshotInfo(long id, long sequence, int schemaVersion, int positionCount, String checksum, Instant createdAt) {}

  public record Validation(boolean valid, String reason) {
    static Validation ok() {
      return new Validation(true, "valid");
    }
  }

  public long interval() {
    return interval;
  }

  /** Creates the snapshot at `sequence`, or returns the existing one. */
  @Transactional
  public SnapshotInfo create(OrganizationContext org, long sequence) {
    long current = currentSequence(org);
    if (sequence < 1 || sequence > current) throw new InvalidBoundaryException("Snapshot sequence " + sequence + " is outside 1.." + current);
    Optional<SnapshotInfo> existing = find(org, sequence);
    if (existing.isPresent()) return existing.get();
    List<PositionBalance> lines = sorted(aggregates.events(org, 0, sequence, InventoryScope.ALL));
    String checksum = checksum(org, sequence, SCHEMA_VERSION, lines);
    long id = jdbc.sql("""
            insert into inventory_snapshot (organization_id, sequence, schema_version, position_count, checksum)
            values (?, ?, ?, ?, ?) returning id""")
        .params(org.organizationId(), sequence, SCHEMA_VERSION, lines.size(), checksum).query(Long.class).single();
    for (PositionBalance line : lines) {
      jdbc.sql("""
              insert into inventory_snapshot_line (organization_id, snapshot_id, position_id, opening_quantity, net_change, last_sequence, event_count)
              values (?, ?, ?, ?, ?, ?, ?)""")
          .params(org.organizationId(), id, line.positionId(), new org.springframework.jdbc.core.SqlParameterValue(java.sql.Types.BIGINT, line.openingQuantity()),
              line.netChange(), line.lastSequence(), line.eventCount())
          .update();
    }
    return find(org, sequence).orElseThrow();
  }

  /** Creates any missing snapshot at a multiple of the interval up to the current sequence. */
  @Transactional
  public List<SnapshotInfo> ensureDue(OrganizationContext org) {
    long current = currentSequence(org);
    List<SnapshotInfo> created = new ArrayList<>();
    for (long s = interval; s <= current; s += interval) {
      if (find(org, s).isEmpty()) created.add(create(org, s));
    }
    return created;
  }

  /** Replaces the snapshot at `sequence` with one computed afresh from the events. */
  @Transactional
  public SnapshotInfo regenerate(OrganizationContext org, long sequence) {
    jdbc.sql("delete from inventory_snapshot where organization_id = ? and sequence = ? and schema_version = ?")
        .params(org.organizationId(), sequence, SCHEMA_VERSION).update();
    return create(org, sequence);
  }

  @Transactional(readOnly = true)
  public List<SnapshotInfo> list(OrganizationContext org) {
    return jdbc.sql("select * from inventory_snapshot where organization_id = ? order by sequence").param(org.organizationId())
        .query((rs, n) -> new SnapshotInfo(rs.getLong("id"), rs.getLong("sequence"), rs.getInt("schema_version"), rs.getInt("position_count"),
            rs.getString("checksum"), Sql.instant(rs, "created_at")))
        .list();
  }

  @Transactional(readOnly = true)
  public Optional<SnapshotInfo> find(OrganizationContext org, long sequence) {
    return list(org).stream().filter(s -> s.sequence() == sequence && s.schemaVersion() == SCHEMA_VERSION).findFirst();
  }

  /** Cheap structural check, run before every use. */
  @Transactional(readOnly = true)
  public Validation validate(OrganizationContext org, SnapshotInfo snapshot) {
    if (snapshot.schemaVersion() != SCHEMA_VERSION) return new Validation(false, "unsupported schema version " + snapshot.schemaVersion());
    if (snapshot.sequence() > currentSequence(org)) return new Validation(false, "sequence is beyond the recorded history");
    List<PositionBalance> lines = sorted(aggregates.snapshotLines(org, snapshot.id(), InventoryScope.ALL));
    if (lines.size() != snapshot.positionCount()) return new Validation(false, "line count " + lines.size() + " differs from " + snapshot.positionCount());
    if (lines.stream().anyMatch(l -> l.lastSequence() > snapshot.sequence())) return new Validation(false, "a line is later than the snapshot");
    if (!checksum(org, snapshot.sequence(), snapshot.schemaVersion(), lines).equals(snapshot.checksum())) return new Validation(false, "checksum mismatch");
    return Validation.ok();
  }

  /** Deep check: the snapshot equals a fresh aggregation of the events up to its sequence. */
  @Transactional(readOnly = true)
  public boolean matchesEvents(OrganizationContext org, SnapshotInfo snapshot) {
    return sorted(aggregates.snapshotLines(org, snapshot.id(), InventoryScope.ALL))
        .equals(sorted(aggregates.events(org, 0, snapshot.sequence(), InventoryScope.ALL)));
  }

  record Usable(SnapshotInfo snapshot, List<String> rejected) {}

  /** The latest valid snapshot at or before `sequence`; invalid ones are reported and skipped. */
  Usable latestUsable(OrganizationContext org, long sequence) {
    List<String> rejected = new ArrayList<>();
    List<SnapshotInfo> candidates = list(org).stream()
        .filter(s -> s.sequence() <= sequence && s.schemaVersion() == SCHEMA_VERSION)
        .sorted(Comparator.comparingLong(SnapshotInfo::sequence).reversed()).toList();
    for (SnapshotInfo candidate : candidates) {
      Validation v = validate(org, candidate);
      if (v.valid()) return new Usable(candidate, rejected);
      rejected.add("snapshot at sequence " + candidate.sequence() + ": " + v.reason());
    }
    return new Usable(null, rejected);
  }

  private long currentSequence(OrganizationContext org) {
    return jdbc.sql("select last_sequence from event_stream where organization_id = ?").param(org.organizationId()).query(Long.class).single();
  }

  private static List<PositionBalance> sorted(List<PositionBalance> lines) {
    return lines.stream().sorted(Comparator.comparingLong(PositionBalance::positionId)).toList();
  }

  /** SHA-256 over a canonical text form of the snapshot (organization, sequence, version and sorted lines). */
  static String checksum(OrganizationContext org, long sequence, int version, List<PositionBalance> sortedLines) {
    StringBuilder text = new StringBuilder("rewind.inventory-snapshot\n").append(version).append('\n')
        .append(org.organizationId()).append('\n').append(sequence).append('\n');
    for (PositionBalance l : sortedLines) {
      text.append(l.positionId()).append(',').append(l.openingQuantity() == null ? "-" : l.openingQuantity()).append(',')
          .append(l.netChange()).append(',').append(l.lastSequence()).append(',').append(l.eventCount()).append('\n');
    }
    try {
      return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.toString().getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }
}
