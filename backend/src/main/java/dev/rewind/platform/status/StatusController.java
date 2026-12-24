package dev.rewind.platform.status;

import java.time.Instant;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.info.BuildProperties;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Public, read-only service status. It reports what is running, never the
 * environment, configuration, database location or credentials.
 */
@RestController
@RequestMapping("/api/v1")
public class StatusController {

  /** Stage of the backend roadmap this build implements. */
  static final String STAGE = "9.4B-api";

  private final ObjectProvider<BuildProperties> build;

  StatusController(ObjectProvider<BuildProperties> build) {
    this.build = build;
  }

  @GetMapping("/status")
  StatusResponse status() {
    BuildProperties b = build.getIfAvailable();
    return new StatusResponse("rewind-backend", b != null ? b.getVersion() : "unknown", "v1", STAGE, Instant.now());
  }

  /** What the status endpoint returns. */
  record StatusResponse(String service, String version, String apiVersion, String stage, Instant time) {}
}
