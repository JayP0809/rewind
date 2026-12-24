package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;

import dev.rewind.platform.config.RewindProperties;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.validation.autoconfigure.ValidationAutoConfiguration;
import org.springframework.context.annotation.Configuration;

/** Unsafe configuration stops the application instead of being accepted silently. */
class RewindPropertiesTest {

  @Configuration
  @EnableConfigurationProperties(RewindProperties.class)
  static class Config {}

  private final ApplicationContextRunner runner = new ApplicationContextRunner()
      .withConfiguration(AutoConfigurations.of(ValidationAutoConfiguration.class))
      .withUserConfiguration(Config.class);

  @Test
  void exactOriginsAreAccepted() {
    runner.withPropertyValues("rewind.cors.allowed-origins=http://localhost:3001,https://rewind.example.com")
        .run(ctx -> assertThat(ctx.getBean(RewindProperties.class).cors().allowedOrigins()).containsExactly("http://localhost:3001", "https://rewind.example.com"));
  }

  @Test
  void anEmptyValueMeansNoOrigins() {
    runner.withPropertyValues("rewind.cors.allowed-origins=").run(ctx -> assertThat(ctx.getBean(RewindProperties.class).cors().allowedOrigins()).isEmpty());
  }

  @Test
  void wildcardsAndPathsAreRejectedAtStartup() {
    for (String bad : new String[] {"*", "https://*.example.com", "http://localhost:3001/app", "localhost:3001"}) {
      runner.withPropertyValues("rewind.cors.allowed-origins=" + bad).run(ctx -> assertThat(ctx).hasFailed());
    }
  }
}
