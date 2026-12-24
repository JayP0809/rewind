package dev.rewind.operation;

import dev.rewind.organization.OrganizationContext;
import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.platform.limits.LimitProperties;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Bounds how much permanent history one workspace can hold. Call it under the
 * organization's stream lock, so the count is exact. It applies to new movements and reported
 * entries only: correcting a mistake is never refused for lack of room.
 */
@Component
@RequiresDatabase
public class WorkspaceQuota {

  private final JdbcClient jdbc;
  private final int maxEvents;

  public WorkspaceQuota(JdbcClient jdbc, LimitProperties limits) {
    this.jdbc = jdbc;
    this.maxEvents = limits.maxEventsPerWorkspace();
  }

  public void requireRoom(OrganizationContext org) {
    // Sequences have no gaps, so the last one is the number of recorded events.
    long events = jdbc.sql("select last_sequence from event_stream where organization_id = ?").param(org.organizationId()).query(Long.class).single();
    if (events >= maxEvents) {
      throw new OperationRejectedException(RejectionReason.WORKSPACE_FULL, "The workspace holds as many entries as it may", Map.of("limit", maxEvents));
    }
  }
}
