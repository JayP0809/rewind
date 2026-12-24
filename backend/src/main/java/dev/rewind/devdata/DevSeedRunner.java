package dev.rewind.devdata;

import dev.rewind.platform.config.RequiresDatabase;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * Seeds fictional development data at startup, only when the dev-seed profile is active
 * (SPRING_PROFILES_ACTIVE=local,dev-seed). No production configuration activates it.
 */
@Component
@RequiresDatabase
@Profile("dev-seed")
class DevSeedRunner implements ApplicationRunner {

  private static final Logger log = LoggerFactory.getLogger(DevSeedRunner.class);
  private final DevDataSeeder seeder;

  DevSeedRunner(DevDataSeeder seeder) {
    this.seeder = seeder;
  }

  @Override
  public void run(ApplicationArguments args) {
    for (var result : java.util.List.of(seeder.seedLedgerFixture(DevDataSeeder.ACME_SLUG, LedgerFixture.load()),
        seeder.seedSecondOrganization(DevDataSeeder.SECOND_SLUG))) {
      log.info("Development data for {}: {} ({} events, {} counts, {} incidents, {} snapshots created)", result.organization().slug(), result.outcome(),
          result.events(), result.counts(), result.incidents(), result.snapshots());
    }
  }
}
