package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;

import dev.rewind.support.PostgresTestBase;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.health.actuate.endpoint.HealthDescriptor;
import org.springframework.boot.health.actuate.endpoint.HealthEndpoint;
import org.springframework.core.env.Environment;
import org.springframework.test.context.ActiveProfiles;

/** The profile for a free host: nothing public or idle reaches the database. Real PostgreSQL. */
@ActiveProfiles("hosted")
class HostedProfileTest extends PostgresTestBase {

  @Autowired HealthEndpoint health;
  @Autowired Environment environment;

  @Test
  void healthDoesNotAskTheDatabaseAndNoConnectionIsHeldIdle() {
    HealthDescriptor all = health.health();
    assertThat(all.getStatus().getCode()).isEqualTo("UP");
    assertThat(health.healthForPath("db")).isNull();
    assertThat(environment.getProperty("spring.datasource.hikari.minimum-idle")).isEqualTo("0");
    assertThat(environment.getProperty("spring.datasource.hikari.keepalive-time")).isEqualTo("0");
  }
}
