package dev.rewind.ledger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.support.PostgresTestBase;
import dev.rewind.support.SharedPostgres;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;

/**
 * Migration behaviour on isolated databases created inside the test container. The developer's
 * own database volume is never touched.
 */
class MigrationTest extends PostgresTestBase {

  private static String newDatabase() throws SQLException {
    String name = "m_" + UUID.randomUUID().toString().replace("-", "");
    asOwner("create database " + name);
    return name;
  }

  private static Flyway flyway(String database, String target) {
    var pg = SharedPostgres.container();
    var config = Flyway.configure().dataSource(SharedPostgres.urlFor(database), pg.getUsername(), pg.getPassword())
        .locations("classpath:db/migration").cleanDisabled(true).validateOnMigrate(true);
    if (target != null) config.target(target);
    return config.load();
  }

  private static long scalar(String database, String sql) throws SQLException {
    try (Connection c = SharedPostgres.owner(database); Statement st = c.createStatement(); ResultSet rs = st.executeQuery(sql)) {
      rs.next();
      return rs.getLong(1);
    }
  }

  @Test
  void aCleanDatabaseReceivesEveryMigrationInOrder() throws SQLException {
    String db = newDatabase();
    var result = flyway(db, null).migrate();
    assertThat(result.migrationsExecuted).isEqualTo(11);
    assertThat(result.targetSchemaVersion).isEqualTo("11");
    assertThat(scalar(db, "select count(*) from flyway_schema_history where success")).isEqualTo(11);
    assertThat(scalar(db, "select count(*) from information_schema.tables where table_schema = 'public' and table_name in "
        + "('organization','event_stream','facility','zone','product','inventory_position','inventory_event','inventory_balance',"
        + "'inventory_snapshot','inventory_snapshot_line','physical_count','incident','incident_event','incident_count',"
        + "'recovery_preview','recovery_record','idempotency_record','audit_event','operation_rejection',"
        + "'app_user','external_identity','organization_membership','personal_organization','starter_dataset','rate_limit_counter','security_event','security_alert','security_scan')")).isEqualTo(28);
  }

  @Test
  void aDatabaseAlreadyAtV1IsUpgradedInPlaceKeepingItsData() throws SQLException {
    String db = newDatabase();
    assertThat(flyway(db, "1").migrate().migrationsExecuted).isEqualTo(1);
    try (Connection c = SharedPostgres.owner(db); Statement st = c.createStatement()) {
      st.execute("insert into organization (id, slug, display_name) values (gen_random_uuid(), 'existing-org', 'Existing (fictional)')");
    }
    var result = flyway(db, null).migrate();
    assertThat(result.migrationsExecuted).isEqualTo(10);
    assertThat(scalar(db, "select count(*) from organization where slug = 'existing-org'")).isEqualTo(1);
    assertThat(scalar(db, "select count(*) from event_stream s join organization o on o.id = s.organization_id where o.slug = 'existing-org' and s.last_sequence = 0"))
        .as("existing organizations get an empty event stream").isEqualTo(1);
  }

  @Test
  void aStage92DatabaseWithHistoryIsUpgradedToTheLatestVersionKeepingIt() throws SQLException {
    String db = newDatabase();
    assertThat(flyway(db, "5").migrate().migrationsExecuted).isEqualTo(5);
    try (Connection c = SharedPostgres.owner(db); Statement st = c.createStatement()) {
      st.execute("insert into organization (id, slug, display_name) values ('00000000-0000-0000-0000-00000000a001', 'older-release', 'Older release (fictional)')");
      st.execute("insert into facility (organization_id, code, display_name, country_code) values ('00000000-0000-0000-0000-00000000a001', 'rtm', 'Rotterdam Hub', 'NL')");
    }
    var result = flyway(db, null).migrate();
    assertThat(result.migrationsExecuted).isEqualTo(6);
    assertThat(result.targetSchemaVersion).isEqualTo("11");
    assertThat(scalar(db, "select count(*) from facility f join organization o on o.id = f.organization_id where o.slug = 'older-release'")).isEqualTo(1);
    assertThat(scalar(db, "select count(*) from organization_membership")).as("no one gains access to existing organizations by upgrading").isZero();
  }

  @Test
  void theMoveToAmericanCitiesRenamesOnlyTheOldFixtureFacilities() throws SQLException {
    String db = newDatabase();
    flyway(db, "10").migrate();
    String org = "00000000-0000-0000-0000-00000000b001";
    try (Connection c = SharedPostgres.owner(db); Statement st = c.createStatement()) {
      st.execute("insert into organization (id, slug, display_name) values ('" + org + "', 'seeded', 'Acme (fictional)')");
      // The four old fixture facilities, then one of another company and one that was never ours.
      st.execute("insert into facility (organization_id, code, display_name, country_code) values "
          + "('" + org + "', 'den', 'Denver Distribution', 'US'), ('" + org + "', 'col', 'Columbus Fulfillment', 'US'), "
          + "('" + org + "', 'aus', 'Austin Regional', 'US'), ('" + org + "', 'rtm', 'Rotterdam Hub', 'NL'), "
          + "('" + org + "', 'ham', 'Nordlicht Rotterdam Crossdock', 'NL'), ('" + org + "', 'own', 'Austin Regional', 'US')");
    }
    assertThat(flyway(db, null).migrate().migrationsExecuted).isEqualTo(1);
    String where = "select count(*) from facility where organization_id = '" + org + "' and ";
    assertThat(scalar(db, where + "country_code = 'US' and (code, display_name) in (('den','Los Angeles Distribution'),"
        + "('col','Chicago Distribution'),('aus','Atlanta Distribution'),('rtm','Dallas Hub'))")).isEqualTo(4);
    assertThat(scalar(db, where + "(code, display_name) in (('ham','Nordlicht Rotterdam Crossdock'),('own','Austin Regional'))"))
        .as("only an exact old fixture row is renamed").isEqualTo(2);
  }

  @Test
  void migratingAgainChangesNothingAndValidates() throws SQLException {
    String db = newDatabase();
    flyway(db, null).migrate();
    assertThat(flyway(db, null).migrate().migrationsExecuted).isZero();
    assertThat(flyway(db, null).validateWithResult().validationSuccessful).isTrue();
    assertThat(scalar(db, "select count(*) from flyway_schema_history")).isEqualTo(11);
  }

  @Test
  void aChangedAppliedMigrationIsDetectedByItsChecksum() throws SQLException {
    String db = newDatabase();
    flyway(db, null).migrate();
    try (Connection c = SharedPostgres.owner(db); Statement st = c.createStatement()) {
      st.execute("update flyway_schema_history set checksum = checksum + 1 where version = '3'");
    }
    assertThat(flyway(db, null).validateWithResult().validationSuccessful).isFalse();
    assertThatThrownBy(() -> flyway(db, null).migrate()).hasMessageContaining("checksum");
  }

  @Test
  void theApplicationConnectsAsTheRuntimeLoginNotTheOwner() {
    assertThat(jdbc.sql("select current_user").query(String.class).single()).isEqualTo(SharedPostgres.APP_USER);
    assertThat(jdbc.sql("select rolsuper or rolcreaterole or rolcreatedb from pg_roles where rolname = current_user").query(Boolean.class).single()).isFalse();
  }

  @Test
  void theRuntimeRoleCanAppendAndReadHistoryButNeverRewriteItOrTheSchema() {
    String check = "select has_table_privilege('rewind_runtime', ?, ?)";
    for (String table : new String[] {"inventory_event", "physical_count", "incident", "incident_event", "incident_count", "recovery_preview",
        "recovery_record", "idempotency_record", "audit_event", "operation_rejection"}) {
      assertThat(jdbc.sql(check).params(table, "INSERT").query(Boolean.class).single()).as(table + " insert").isTrue();
      assertThat(jdbc.sql(check).params(table, "SELECT").query(Boolean.class).single()).as(table + " select").isTrue();
      for (String privilege : new String[] {"UPDATE", "DELETE", "TRUNCATE"}) {
        assertThat(jdbc.sql(check).params(table, privilege).query(Boolean.class).single()).as(table + " " + privilege).isFalse();
      }
    }
    assertThat(jdbc.sql(check).params("event_stream", "UPDATE").query(Boolean.class).single()).as("the sequence counter").isFalse();
    assertThat(jdbc.sql(check).params("inventory_balance", "UPDATE").query(Boolean.class).single()).as("the derived projection").isTrue();
    assertThat(jdbc.sql("select has_schema_privilege('rewind_runtime', 'public', 'CREATE')").query(Boolean.class).single()).isFalse();
    assertThat(jdbc.sql("select count(*) from pg_class where relname = 'flyway_schema_history' and has_table_privilege('rewind_runtime', oid, 'SELECT')")
        .query(Long.class).single()).isZero();
  }
}
