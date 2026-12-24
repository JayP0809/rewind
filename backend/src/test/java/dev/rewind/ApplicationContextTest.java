package dev.rewind;

import static org.assertj.core.api.Assertions.assertThat;

import dev.rewind.platform.config.RewindProperties;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.context.ActiveProfiles;

/** The application context starts without a database, with security on and no generated login. */
@SpringBootTest
@ActiveProfiles("nodb")
class ApplicationContextTest {

  @Autowired ApplicationContext context;

  @Test
  void startsWithDefaultDenySecurityAndNoGeneratedUser() {
    assertThat(context.getBeansOfType(SecurityFilterChain.class)).hasSize(1);
    assertThat(context.getBeansOfType(UserDetailsService.class)).as("no default in-memory user or password").isEmpty();
    assertThat(context.getBean(RewindProperties.class).cors().allowedOrigins()).as("no cross-origin access by default").isEmpty();
  }
}
