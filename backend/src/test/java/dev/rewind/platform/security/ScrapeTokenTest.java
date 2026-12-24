package dev.rewind.platform.security;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class ScrapeTokenTest {

  @Test
  void aShortScrapeTokenStopsTheApplication() {
    assertThatThrownBy(() -> SecurityConfig.scraper("too-short"))
        .isInstanceOf(IllegalStateException.class).hasMessageContaining("32 characters");
  }
}
