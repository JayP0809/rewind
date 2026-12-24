package dev.rewind.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.support.PostgresTestBase;
import dev.rewind.support.SharedPostgres;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Real PostgreSQL integration: Flyway migrations, constraints and readiness,
 * against a throwaway container, never the development database. Skipped (not
 * passed) when Docker is not available. Tests here roll back.
 */
@Transactional
class PostgresIntegrationTest extends PostgresTestBase {

  @Autowired DataSource dataSource;
  @Autowired PlatformTransactionManager transactionManager;
  @Autowired MockMvc mvc;

  @Test
  void flywayAppliedTheBaselineMigration() throws Exception {
    // The migration history belongs to the schema owner; the runtime role cannot read it.
    var applied = new java.util.ArrayList<String>();
    try (var c = SharedPostgres.owner(); var rs = c.createStatement().executeQuery("select version, success from flyway_schema_history where version is not null order by installed_rank")) {
      while (rs.next()) applied.add(rs.getString("version") + ":" + rs.getBoolean("success"));
    }
    assertThat(applied).containsExactly("1:true", "2:true", "3:true", "4:true", "5:true", "6:true", "7:true", "8:true", "9:true", "10:true", "11:true");
    Integer tables = jdbc.sql("select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'organization'").query(Integer.class).single();
    assertThat(tables).isEqualTo(1);
  }

  @Test
  void constraintsGuardOrganizationData() {
    insert("acme-logistics", "Acme Logistics Co. (fictional)");
    assertRejected("organization_slug_key", "acme-logistics", "Duplicate");
    assertRejected("organization_slug_format", "Not A Slug", "Bad slug");
    assertRejected("organization_display_name_length", "empty-name", "");
    assertThat(jdbc.sql("select count(*) from organization where slug in ('acme-logistics', 'empty-name')").query(Integer.class).single())
        .as("only the valid row was kept").isEqualTo(1);
  }

  private void insert(String slug, String displayName) {
    jdbc.sql("insert into organization (id, slug, display_name) values (?, ?, ?)").params(UUID.randomUUID(), slug, displayName).update();
  }

  /**
   * PostgreSQL aborts a transaction after any error, so each violation runs in its own savepoint
   * (nested transaction) and the next statement can still be checked.
   */
  private void assertRejected(String constraint, String slug, String displayName) {
    TransactionTemplate savepoint = new TransactionTemplate(transactionManager);
    savepoint.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    assertThatThrownBy(() -> savepoint.executeWithoutResult(status -> insert(slug, displayName)))
        .isInstanceOf(DataIntegrityViolationException.class)
        .hasMessageContaining(constraint);
  }

  @Test
  void eachTestStartsFromTheMigratedSchemaOnly() {
    Integer rows = jdbc.sql("select count(*) from organization where slug = 'acme-logistics'").query(Integer.class).single();
    assertThat(rows).as("test transactions roll back, so no data leaks between tests").isZero();
  }

  @Test
  void theTestDatabaseIsTheContainerNotTheDevelopmentDatabase() throws Exception {
    var connection = DataSourceUtils.getConnection(dataSource);
    try {
      assertThat(connection.getMetaData().getURL()).isEqualTo(SharedPostgres.container().getJdbcUrl()).doesNotContain("localhost:5432/");
    } finally {
      DataSourceUtils.releaseConnection(connection, dataSource);
    }
  }

  @Test
  void readinessIncludesTheDatabase() throws Exception {
    mvc.perform(get("/actuator/health/readiness")).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("UP")).andExpect(jsonPath("$.components").doesNotExist());
  }
}
