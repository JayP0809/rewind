package dev.rewind.monitoring;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

/**
 * Finds "this happened {@code threshold} times within {@code window}" in a subject's records. Pure,
 * so accuracy can be tested without a database.
 */
final class Burst {

  /**
   * One record, or a tally of identical ones.
   *
   * @param at when it happened; {@code until} when the last one of a tally happened
   * @param since when it first entered the records: only what entered after an alert was closed counts
   *     toward a new one
   * @param recordedAt when the records last changed, used to avoid reading the same thing twice
   * @param facts identifiers worth keeping as evidence, such as an operation or a transaction id
   */
  record Moment(Instant at, Instant until, Instant since, Instant recordedAt, int count, Map<String, String> facts) {}

  record Found(Instant first, Instant last, Instant coveredUntil, int count, List<Moment> moments) {}

  private Burst() {}

  /** The records from the start of the first window that reaches the threshold, or null when none does. */
  static Found find(List<Moment> records, int threshold, java.time.Duration window) {
    List<Moment> sorted = records.stream().sorted(Comparator.comparing(Moment::at)).toList();
    int from = 0;
    int inWindow = 0;
    for (int to = 0; to < sorted.size(); to++) {
      inWindow += sorted.get(to).count();
      while (sorted.get(to).at().isAfter(sorted.get(from).at().plus(window))) inWindow -= sorted.get(from++).count();
      if (inWindow >= threshold) return of(sorted.subList(from, sorted.size()));
    }
    return null;
  }

  static Found of(List<Moment> records) {
    List<Moment> sorted = new ArrayList<>(records);
    sorted.sort(Comparator.comparing(Moment::at));
    Instant last = sorted.stream().map(Moment::until).max(Comparator.naturalOrder()).orElseThrow();
    Instant covered = sorted.stream().map(Moment::recordedAt).max(Comparator.naturalOrder()).orElseThrow();
    return new Found(sorted.getFirst().at(), last, covered, sorted.stream().mapToInt(Moment::count).sum(), List.copyOf(sorted));
  }
}
