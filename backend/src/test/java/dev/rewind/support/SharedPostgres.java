package dev.rewind.support;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * One throwaway PostgreSQL 17 container for the whole test run (never the development database).
 * It mirrors the production access model: the container's superuser plays the schema owner and
 * runs Flyway; the application connects as rewind_app, a member of the rewind_runtime role.
 */
public final class SharedPostgres {

  public static final String APP_USER = "rewind_app";
  private static PostgreSQLContainer container;
  private static String appPassword;

  private SharedPostgres() {}

  public static synchronized PostgreSQLContainer container() {
    if (container == null) {
      PostgreSQLContainer pg = new PostgreSQLContainer("postgres:17-alpine");
      pg.start();
      appPassword = UUID.randomUUID().toString();
      try (Connection c = DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword()); Statement st = c.createStatement()) {
        st.execute("create role rewind_runtime nologin");
        st.execute("create role " + APP_USER + " login password '" + appPassword + "' in role rewind_runtime");
      } catch (SQLException e) {
        throw new IllegalStateException("Could not create the test roles", e);
      }
      container = pg;
    }
    return container;
  }

  public static String appPassword() {
    container();
    return appPassword;
  }

  /** A connection as the schema owner (the container superuser), for checks the runtime role may not perform. */
  public static Connection owner() throws SQLException {
    return owner(null);
  }

  public static Connection owner(String database) throws SQLException {
    PostgreSQLContainer pg = container();
    return DriverManager.getConnection(database == null ? pg.getJdbcUrl() : urlFor(database), pg.getUsername(), pg.getPassword());
  }

  public static String urlFor(String database) {
    PostgreSQLContainer pg = container();
    return "jdbc:postgresql://" + pg.getHost() + ":" + pg.getMappedPort(PostgreSQLContainer.POSTGRESQL_PORT) + "/" + database;
  }
}
