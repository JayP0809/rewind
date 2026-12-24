package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.Role;
import dev.rewind.support.Concurrency;
import java.sql.SQLException;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.Test;

/** The optional fictional data: only your own empty workspace, once, all or nothing. */
class ApiStarterDatasetTest extends ApiTestBase {

  private long events(UUID organization) {
    return jdbc.sql("select count(*) from inventory_event where organization_id = ?").param(organization).query(Long.class).single();
  }

  private int load(Person person, UUID organization) throws Exception {
    return send(person, path(organization, "/starter-dataset"), null, null).andReturn().getResponse().getStatus();
  }

  @Test
  void anOwnerLoadsItOnceIntoTheirOwnWorkspace() throws Exception {
    Person owner = person();
    Person bystander = person();
    UUID mine = owner.personalWorkspace();
    read(owner, path(mine, "/starter-dataset")).andExpect(jsonPath("$.loaded").value(false));
    assertThat(events(mine)).as("nothing is loaded by signing in").isZero();

    send(owner, path(mine, "/starter-dataset"), null, null).andExpect(status().isCreated()).andExpect(jsonPath("$.events").value(2067))
        .andExpect(jsonPath("$.dataset").value("acme-logistics.v1"));
    send(owner, path(mine, "/starter-dataset"), null, null).andExpect(status().isOk()).andExpect(jsonPath("$.events").value(2067));

    assertThat(events(mine)).isEqualTo(2067);
    assertThat(events(bystander.personalWorkspace())).isZero();
    read(bystander, path(mine, "/inventory")).andExpect(status().isForbidden());
    read(owner, path(mine, "/incidents/INC-4471/recovery-assessment")).andExpect(jsonPath("$.beforeQuantity").value(355))
        .andExpect(jsonPath("$.afterQuantity").value(441));
    read(owner, path(mine, "/audit-events?action=workspace.starter_dataset_loaded")).andExpect(jsonPath("$.totalItems").value(1))
        .andExpect(jsonPath("$.items[0].actorId").value(owner.userId().toString()));
  }

  @Test
  void onlyThePersonTheWorkspaceBelongsTo() throws Exception {
    Person owner = person();
    var shared = newOrganization();
    Person admin = member(shared, Role.ADMINISTRATOR);
    Person invitedAdmin = join(person(), owner.personalWorkspace(), Role.ADMINISTRATOR);
    Person invitedOperator = join(person(), owner.personalWorkspace(), Role.OPERATOR);

    assertThat(load(admin, shared.organizationId())).as("not a personal workspace").isEqualTo(403);
    assertThat(load(invitedAdmin, owner.personalWorkspace())).as("someone else's personal workspace").isEqualTo(403);
    assertThat(load(invitedOperator, owner.personalWorkspace())).isEqualTo(403);
    assertThat(load(person(), owner.personalWorkspace())).isEqualTo(403);
    assertThat(events(owner.personalWorkspace()) + events(shared.organizationId())).isZero();
  }

  @Test
  void aWorkspaceWithDataIsLeftAlone() throws Exception {
    Person owner = person();
    UUID mine = owner.personalWorkspace();
    asOwnerQuietly("insert into facility (organization_id, code, display_name, country_code) values ('" + mine + "', 'own', 'My site', 'NL')");
    send(owner, path(mine, "/starter-dataset"), null, null).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("WORKSPACE_NOT_EMPTY"));
    assertThat(events(mine)).isZero();
    assertThat(jdbc.sql("select count(*) from starter_dataset where organization_id = ?").param(mine).query(Long.class).single()).isZero();
  }

  @Test
  void concurrentRequestsLoadItOnce() throws Exception {
    Person owner = person();
    UUID mine = owner.personalWorkspace();
    List<Callable<Integer>> tasks = List.of(() -> load(owner, mine), () -> load(owner, mine), () -> load(owner, mine));
    assertThat(Concurrency.race(tasks).stream().map(r -> r.value()).sorted().toList()).containsExactly(200, 200, 201);
    assertThat(events(mine)).isEqualTo(2067);
  }

  @Test
  void theDatabaseItselfRefusesStarterDataForASharedWorkspace() {
    var shared = newOrganization();
    Person someone = person();
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> jdbc.sql(
            "insert into starter_dataset (organization_id, dataset, loaded_by, events, correlation_id) values (?, 'acme-logistics.v1', ?, 1, ?)")
        .params(shared.organizationId(), someone.userId(), UUID.randomUUID()).update())
        .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    assertPermissionDenied(() -> jdbc.sql("delete from starter_dataset").update());
  }

  private static void asOwnerQuietly(String sql) {
    try {
      asOwner(sql);
    } catch (SQLException e) {
      throw new IllegalStateException(e);
    }
  }
}
