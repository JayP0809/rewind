package dev.rewind.platform.config;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

/**
 * Rewind's own settings, validated at startup: an invalid value stops the
 * application instead of running with an unsafe default.
 *
 * @param cors browser origins allowed to call the read-only endpoints
 */
@Validated
@ConfigurationProperties("rewind")
public record RewindProperties(@Valid @NotNull Cors cors) {

  public RewindProperties {
    if (cors == null) cors = new Cors(List.of());
  }

  /**
   * @param allowedOrigins exact origins (scheme, host, optional port; no paths or wildcards). Empty means none.
   */
  public record Cors(@NotNull List<@Pattern(regexp = "^https?://[a-z0-9.-]+(:\\d{1,5})?$", message = "must be an exact origin such as http://localhost:3001") String> allowedOrigins) {

    public Cors {
      allowedOrigins = allowedOrigins == null ? List.of() : allowedOrigins.stream().filter(o -> o != null && !o.isBlank()).toList();
    }
  }
}
