package dev.rewind.platform.limits;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Bounds that protect a small, free-tier server. Request rates are per signed-in person. Read
 * rates are kept in memory (per instance, reset on restart); everything that changes something is
 * counted in the database, as are the storage budgets, so those survive restarts.
 *
 * @param readsPerMinute read requests per person per minute
 * @param writesPerMinute state-changing requests per person per minute
 * @param writesPerHour state-changing requests per person per hour (each may add permanent rows)
 * @param starterPerHour starter dataset requests per person per hour
 * @param newAccountsPerHour accounts (each with a workspace) the whole server creates per hour
 * @param maxStarterWorkspaces workspaces that may ever hold the starter dataset
 * @param maxRequestBytes largest accepted request body
 * @param writesPerDay state-changing requests per person per day, which bounds permanent rows
 * @param maxEventsPerWorkspace recorded inventory entries one workspace may hold (corrections exempt)
 */
@ConfigurationProperties("rewind.limits")
public record LimitProperties(
    @DefaultValue("300") int readsPerMinute,
    @DefaultValue("60") int writesPerMinute,
    @DefaultValue("600") int writesPerHour,
    @DefaultValue("10") int starterPerHour,
    @DefaultValue("30") int newAccountsPerHour,
    @DefaultValue("100") int maxStarterWorkspaces,
    @DefaultValue("16384") int maxRequestBytes,
    @DefaultValue("2000") int writesPerDay,
    @DefaultValue("10000") int maxEventsPerWorkspace) {

  public LimitProperties {
    if (readsPerMinute < 1 || writesPerMinute < 1 || writesPerHour < 1 || starterPerHour < 1 || newAccountsPerHour < 1 || maxStarterWorkspaces < 0 || maxRequestBytes < 1024 || writesPerDay < 1 || maxEventsPerWorkspace < 1) {
      throw new IllegalArgumentException("rewind.limits values must be positive");
    }
  }
}
