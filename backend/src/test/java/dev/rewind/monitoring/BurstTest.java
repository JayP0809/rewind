package dev.rewind.monitoring;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The arithmetic of "this often within this long", and the safety of exported text. No database. */
class BurstTest {

  private static final Instant T = Instant.parse("2026-11-01T10:00:00Z");
  private static final Duration TEN = Duration.ofMinutes(10);

  private static Burst.Moment at(int seconds, int count) {
    Instant when = T.plusSeconds(seconds);
    return new Burst.Moment(when, when, when, when, count, Map.of());
  }

  @Test
  void theThresholdMustBeReachedInsideOneWindow() {
    assertThat(Burst.find(List.of(at(0, 1), at(300, 1), at(900, 1), at(1600, 1)), 3, TEN)).isNull();
    assertThat(Burst.find(List.of(at(0, 1), at(300, 1), at(600, 1)), 3, TEN).count()).isEqualTo(3);
    assertThat(Burst.find(List.of(at(0, 1), at(300, 1), at(601, 1)), 3, TEN)).isNull();
    assertThat(Burst.find(List.of(at(0, 2), at(30, 1)), 3, TEN).count()).isEqualTo(3);
    assertThat(Burst.find(List.of(), 1, TEN)).isNull();
  }

  @Test
  void theAlertStartsAtTheFirstRecordOfTheBurstNotAtAnOlderStray() {
    var found = Burst.find(List.of(at(0, 1), at(5_000, 1), at(5_100, 1), at(5_200, 1), at(5_300, 1)), 3, TEN);
    assertThat(found.first()).isEqualTo(T.plusSeconds(5_000));
    assertThat(found.last()).isEqualTo(T.plusSeconds(5_300));
    assertThat(found.count()).isEqualTo(4);
  }

  @Test
  void exportedTextNeverStartsASpreadsheetFormulaAndNumbersStayNumbers() {
    for (String text : List.of("=1+1", "+44", "-2+3", "@SUM(A1)", "\tx", "\rx")) {
      assertThat(SecurityExportService.cell(text)).startsWith("\"'");
    }
    assertThat(SecurityExportService.cell("Scanner \"RT-07\"")).isEqualTo("\"Scanner \"\"RT-07\"\"\"");
    assertThat(SecurityExportService.cell(-86)).isEqualTo("-86");
    assertThat(SecurityExportService.cell(null)).isEmpty();
  }
}
