package dev.rewind;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;

/**
 * Rewind backend: a modular monolith. Domain modules sit on a shared platform layer (API errors,
 * security, configuration, status); see backend/README.md.
 *
 * <p>The generated in-memory user is excluded: there is no login yet, and a
 * default password must never be created or logged.
 */
@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
@ConfigurationPropertiesScan
public class RewindApplication {

  public static void main(String[] args) {
    SpringApplication.run(RewindApplication.class, args);
  }
}
