package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.Role;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.Concurrency;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.function.IntFunction;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MvcResult;

/** Changes through the API: idempotency, expected versions, preview validation and atomic recovery. */
class ApiMutationTest extends ApiTestBase {

  private OrganizationContext org;
  private Person operator;
  private Person approver;

  @BeforeEach
  void warehouse() {
    org = duplicateIncident();
    operator = member(org, Role.OPERATOR);
    approver = member(org, Role.RECOVERY_APPROVER);
  }

  @Test
  void aMovementIsRecordedOnceHoweverOftenItIsSent() throws Exception {
    String key = key();
    String body = movement("TX-90001", "receipt", 12, beamsVersion(operator, org));
    MvcResult first = send(operator, path(org, "/movements"), key, body).andExpect(status().isCreated())
        .andExpect(header().string("Location", containsString("/transactions/TX-90001")))
        .andExpect(jsonPath("$.balanceBefore").value(308)).andExpect(jsonPath("$.balanceAfter").value(320))
        .andExpect(jsonPath("$.replayed").value(false)).andReturn();
    send(operator, path(org, "/movements"), key, body).andExpect(status().isOk()).andExpect(jsonPath("$.replayed").value(true))
        .andExpect(jsonPath("$.sequence").value((Integer) value(first, "$.sequence")));
    assertThat(rows("inventory_event", org)).isEqualTo(6);

    send(operator, path(org, "/movements"), key, movement("TX-90001", "receipt", 13, 5)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
  }

  @Test
  void theKeyIsRequiredAndChecked() throws Exception {
    String body = movement("TX-90001", "receipt", 1, 0);
    for (String key : new String[] {null, "short", "has a space in it", "x".repeat(129)}) {
      send(operator, path(org, "/movements"), key, body).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
          .andExpect(jsonPath("$.details.problem").value(containsString("Idempotency-Key")));
    }
    assertThat(rows("inventory_event", org)).isEqualTo(5);
  }

  @Test
  void staleVersionsAndImpossibleStockChangeNothing() throws Exception {
    long version = beamsVersion(operator, org);
    send(operator, path(org, "/movements"), key(), movement("TX-90001", "sale", -1, version - 1)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("VERSION_CONFLICT")).andExpect(jsonPath("$.details.currentVersion").value((int) version));
    send(operator, path(org, "/movements"), key(), movement("TX-90002", "sale", -309, version)).andExpect(status().isUnprocessableEntity())
        .andExpect(jsonPath("$.code").value("PRECONDITION_FAILED"));
    send(operator, path(org, "/movements"), key(), movement("TX-90003", "sale", 5, version)).andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.details.problem").isNotEmpty());
    assertThat(rows("inventory_event", org)).isEqualTo(5);
    // Refusals are kept for people who may read the audit history.
    read(approver, path(org, "/operation-rejections?reason=VERSION_CONFLICT")).andExpect(jsonPath("$.totalItems").value(1))
        .andExpect(jsonPath("$.items[0].actorId").value(operator.userId().toString()));
  }

  @Test
  void requestBodiesAreStrict() throws Exception {
    String good = movement("TX-90001", "receipt", 1, 0);
    for (String body : List.of(good.replace("\"quantity\":1", "\"quantity\":1.9"), good.replace("\"quantity\":1", "\"quantity\":\"1\""),
        good.replace("}", ",\"unexpected\":true}"), "{not json", "[]")) {
      send(operator, path(org, "/movements"), key(), body).andExpect(status().isBadRequest());
    }
    send(operator, path(org, "/movements"), key(), "{}").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
    send(operator, path(org, "/movements"), key(), "{\"documentRef\":\"" + "x".repeat(20_000) + "\"}").andExpect(status().is(413))
        .andExpect(jsonPath("$.code").value("REQUEST_TOO_LARGE"));
    assertThat(rows("inventory_event", org)).isEqualTo(5);
  }

  @Test
  void aSourceFactIsKeptAsReported() throws Exception {
    String fact = "{\"transactionId\":\"TX-90010\",\"type\":\"sale\",\"facility\":\"rtm\",\"zone\":\"STO-B\",\"sku\":\"SKU-20193\",\"quantity\":-9000,"
        + "\"documentRef\":\"SO-1\",\"occurredAt\":\"2026-11-02T10:00:00Z\",\"reportedActor\":\"Scanner 7\"}";
    send(operator, path(org, "/facts"), key(), fact).andExpect(status().isCreated()).andExpect(jsonPath("$.balanceAfter").value(-8692));
    send(operator, path(org, "/facts"), key(), fact).andExpect(status().is4xxClientError());
    send(operator, path(org, "/facts"), key(), fact.replace("\"sale\"", "\"compensation\"")).andExpect(status().isBadRequest());
  }

  @Test
  void previewApproveVerifyAndAudit() throws Exception {
    MvcResult preview = send(operator, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated())
        .andExpect(jsonPath("$.assessment.beforeQuantity").value(308)).andExpect(jsonPath("$.assessment.afterQuantity").value(394)).andReturn();
    assertThat(rows("inventory_event", org)).as("a preview changes no stock").isEqualTo(5);
    String approvals = path(org, "/incidents/INC-4471/recovery-approvals");

    send(operator, approvals, key(), approval(preview, true)).andExpect(status().isForbidden());
    // No physical count supports this one, so the approver has to say so.
    send(approver, approvals, key(), approval(preview, false)).andExpect(status().isUnprocessableEntity())
        .andExpect(jsonPath("$.code").value("EVIDENCE_NOT_ACKNOWLEDGED"));
    String digest = value(preview, "$.planDigest");
    String otherDigest = (digest.startsWith("0") ? "1" : "0") + digest.substring(1);
    send(approver, approvals, key(), approval(preview, true).replace(digest, otherDigest)).andExpect(status().is4xxClientError());

    String key = key();
    MvcResult done = send(approver, approvals, key, approval(preview, true)).andExpect(status().isCreated())
        .andExpect(jsonPath("$.beforeQuantity").value(308)).andExpect(jsonPath("$.afterQuantity").value(394))
        .andExpect(jsonPath("$.compensationTransactionId").value("TX-C88214")).andReturn();
    send(approver, approvals, key, approval(preview, true)).andExpect(status().isOk())
        .andExpect(jsonPath("$.recoveryId").value((String) value(done, "$.recoveryId")));
    send(approver, approvals, key(), approval(preview, true)).andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ALREADY_RECOVERED"));

    assertThat(rows("inventory_event", org)).isEqualTo(6);
    assertThat(rows("recovery_record", org)).isEqualTo(1);
    read(operator, path(org, "/incidents/INC-4471/recovery-verification")).andExpect(status().isOk())
        .andExpect(jsonPath("$.checks[?(@.passed == false)]").isEmpty());
    read(operator, path(org, "/recoveries")).andExpect(jsonPath("$.items[0].incidentRef").value("INC-4471"))
        .andExpect(jsonPath("$.items[0].actorId").doesNotExist());
    read(approver, path(org, "/audit-events?action=recovery.approved")).andExpect(jsonPath("$.items[0].actorId").value(approver.userId().toString()))
        .andExpect(jsonPath("$.items[0].incidentRef").value("INC-4471"));
    read(operator, path(org, "/inventory?zone=STO-B")).andExpect(jsonPath("$.items[0].quantity").value(394));
    read(operator, path(org, "/transactions/TX-88214")).andExpect(status().isOk()); // the mistake stays visible
  }

  @Test
  void aChangeAfterThePreviewMakesItStale() throws Exception {
    MvcResult preview = send(approver, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();
    send(operator, path(org, "/movements"), key(), movement("TX-90001", "sale", -1, beamsVersion(operator, org))).andExpect(status().isCreated());
    send(approver, path(org, "/incidents/INC-4471/recovery-approvals"), key(), approval(preview, true)).andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("STALE_PREVIEW"));
    assertThat(rows("recovery_record", org)).isZero();
  }

  /** Sends the requests at the same moment and returns their status codes. */
  private static List<Integer> race(int count, IntFunction<Callable<Integer>> request) throws Exception {
    List<Callable<Integer>> tasks = new ArrayList<>();
    for (int i = 0; i < count; i++) tasks.add(request.apply(i));
    return Concurrency.race(tasks).stream().map(r -> {
      assertThat(r.error()).isNull();
      return r.value();
    }).sorted().toList();
  }

  @Test
  void concurrentMovementsFromTheSameVersionProduceExactlyOne() throws Exception {
    long version = beamsVersion(operator, org);
    var codes = race(8, i -> () -> send(operator, path(org, "/movements"), key(), movement("TX-9100" + i, "sale", -10, version))
        .andReturn().getResponse().getStatus());
    assertThat(codes).containsExactly(201, 409, 409, 409, 409, 409, 409, 409);
    assertThat(rows("inventory_event", org)).isEqualTo(6);
  }

  @Test
  void concurrentRetriesWithOneKeyProduceExactlyOne() throws Exception {
    String key = key();
    String body = movement("TX-92001", "receipt", 3, beamsVersion(operator, org));
    var codes = race(8, i -> () -> send(operator, path(org, "/movements"), key, body).andReturn().getResponse().getStatus());
    assertThat(codes).containsExactly(200, 200, 200, 200, 200, 200, 200, 201);
    assertThat(rows("inventory_event", org)).isEqualTo(6);
  }

  @Test
  void concurrentApprovalsCorrectTheMistakeOnce() throws Exception {
    MvcResult preview = send(approver, path(org, "/incidents/INC-4471/recovery-previews"), null, null).andExpect(status().isCreated()).andReturn();
    String body = approval(preview, true);
    var codes = race(6, i -> () -> send(approver, path(org, "/incidents/INC-4471/recovery-approvals"), key(), body).andReturn().getResponse().getStatus());
    assertThat(codes).containsExactly(201, 409, 409, 409, 409, 409);
    assertThat(rows("recovery_record", org)).isEqualTo(1);
    assertThat(rows("inventory_event", org)).isEqualTo(6);
  }
}
