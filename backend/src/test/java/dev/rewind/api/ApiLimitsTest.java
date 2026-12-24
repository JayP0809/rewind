package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.AccountService;
import dev.rewind.access.AuthenticatedIdentity;
import dev.rewind.platform.limits.LimitProperties;
import dev.rewind.platform.limits.RateLimitedException;
import dev.rewind.support.TestIdp;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** The bounds that protect a small server, with deliberately tiny values. */
@TestPropertySource(properties = {"rewind.limits.reads-per-minute=3", "rewind.limits.writes-per-minute=2", "rewind.limits.max-starter-workspaces=0"})
class ApiLimitsTest extends ApiTestBase {

  @Autowired PlatformTransactionManager transactions;

  @Test
  void eachPersonHasTheirOwnRequestBudget() throws Exception {
    Person busy = person();
    Person other = person();
    String mine = path(busy.personalWorkspace(), "/inventory");
    for (int i = 0; i < 3; i++) read(busy, mine).andExpect(status().isOk());
    read(busy, mine).andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("RATE_LIMITED"))
        .andExpect(header().exists("Retry-After"));
    read(busy, "/api/v1/me").andExpect(status().isTooManyRequests());
    read(other, path(other.personalWorkspace(), "/inventory")).andExpect(status().isOk());
  }

  @Test
  void writesIncludingAccountCreationAreLimited() throws Exception {
    Person person = person();
    for (int i = 0; i < 2; i++) send(person, "/api/v1/me/account", null, null).andExpect(status().isOk());
    send(person, "/api/v1/me/account", null, null).andExpect(status().isTooManyRequests());
  }

  @Test
  void theStarterDataStopsAtItsServerWideBudget() throws Exception {
    Person person = person();
    send(person, path(person.personalWorkspace(), "/starter-dataset"), null, null).andExpect(status().isTooManyRequests())
        .andExpect(jsonPath("$.code").value("STARTER_CAPACITY_REACHED"));
    assertThat(jdbc.sql("select count(*) from inventory_event where organization_id = ?").param(person.personalWorkspace()).query(Long.class).single())
        .isZero();
  }

  @Test
  void newAccountsPerHourAreBoundedButExistingOnesStillSignIn() {
    Person existing = person();
    long recent = jdbc.sql("select count(*) from app_user where created_at > clock_timestamp() - interval '1 hour'").query(Long.class).single();
    var limited = new AccountService(jdbc, organizations, new LimitProperties(1, 1, 1, 1, (int) recent, 0, 16384, 1, 1));
    var tx = new TransactionTemplate(transactions);
    var newcomer = new AuthenticatedIdentity(TestIdp.ISSUER, TestIdp.newSubject(), null);
    assertThatThrownBy(() -> tx.execute(s -> limited.provision(newcomer))).isInstanceOf(RateLimitedException.class);
    assertThat(tx.execute(s -> limited.provision(new AuthenticatedIdentity(TestIdp.ISSUER, existing.subject(), null))).account().id())
        .isEqualTo(existing.userId());
  }
}
