package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.Role;
import dev.rewind.organization.OrganizationContext;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;

/** The bound on how much permanent history one workspace can hold. */
@TestPropertySource(properties = "rewind.limits.max-events-per-workspace=6")
class ApiQuotaTest extends ApiTestBase {

  @Test
  void aFullWorkspaceTakesNoNewEntriesButMistakesCanStillBeCorrected() throws Exception {
    OrganizationContext org = duplicateIncident(); // five recorded events
    Person person = member(org, Role.ADMINISTRATOR);
    String key = key();
    String last = movement("TX-97001", "receipt", 1, beamsVersion(person, org));
    send(person, path(org, "/movements"), key, last).andExpect(status().isCreated());

    send(person, path(org, "/movements"), key(), movement("TX-97002", "receipt", 1, beamsVersion(person, org)))
        .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("WORKSPACE_FULL")).andExpect(jsonPath("$.details.limit").value(6));
    send(person, path(org, "/facts"), key(), "{\"transactionId\":\"TX-97003\",\"type\":\"receipt\",\"facility\":\"rtm\",\"zone\":\"PCK\","
        + "\"sku\":\"SKU-10432\",\"quantity\":1,\"documentRef\":\"DOC-97003\",\"occurredAt\":\"2026-11-02T00:00:00Z\"}")
        .andExpect(status().isConflict());
    assertThat(rows("inventory_event", org)).isEqualTo(6);

    // Repeating the request that filled it still returns its first result.
    send(person, path(org, "/movements"), key, last).andExpect(status().isOk());
    MvcResult preview = send(person, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();
    send(person, path(org, "/incidents/INC-4471/recovery-approvals"), key(), approval(preview, true)).andExpect(status().isCreated());
    assertThat(rows("inventory_event", org)).isEqualTo(7);
  }
}
