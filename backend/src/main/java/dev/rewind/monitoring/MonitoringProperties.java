package dev.rewind.monitoring;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * @param scanInterval how often records are checked against the rules
 * @param eventRetentionDays how long security events are kept (the database refuses less than 30)
 * @param alertRetentionDays how long resolved alerts are kept (the database refuses less than 30)
 * @param maxOpenAlerts open alerts one workspace may hold; further findings wait until some are resolved
 */
@ConfigurationProperties("rewind.monitoring")
public record MonitoringProperties(
    @DefaultValue("PT30S") Duration scanInterval,
    @DefaultValue("90") int eventRetentionDays,
    @DefaultValue("365") int alertRetentionDays,
    @DefaultValue("200") int maxOpenAlerts) {

  public MonitoringProperties {
    if (scanInterval.compareTo(Duration.ofSeconds(1)) < 0 || eventRetentionDays < 30 || alertRetentionDays < 30 || maxOpenAlerts < 1) {
      throw new IllegalArgumentException("rewind.monitoring: scan interval at least 1 second, retention at least 30 days");
    }
  }
}
