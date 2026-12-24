package dev.rewind.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.access.Role;
import dev.rewind.organization.OrganizationContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** What the read endpoints return: paging, filters, unknown values, history and errors. */
class ApiReadTest extends ApiTestBase {

  private OrganizationContext org;
  private Person viewer;

  @BeforeEach
  void warehouse() {
    org = duplicateIncident();
    viewer = member(org, Role.VIEWER);
  }

  private org.springframework.test.web.servlet.ResultActions fetch(String rest) throws Exception {
    return read(viewer, path(org, rest));
  }

  @Test
  void facilitiesAndProducts() throws Exception {
    fetch("/facilities").andExpect(status().isOk()).andExpect(jsonPath("$[0].code").value("rtm"))
        .andExpect(jsonPath("$[0].zones[*].code", contains("PCK", "RCV", "STO-B")))
        .andExpect(jsonPath("$[0].zones[1].holdsStock").value(false)).andExpect(jsonPath("$[0].zones[2].holdsStock").value(true));
    fetch("/facilities/nope").andExpect(status().isNotFound());
    fetch("/products?size=1").andExpect(jsonPath("$.items[0].sku").value("SKU-10432")).andExpect(jsonPath("$.totalItems").value(2))
        .andExpect(jsonPath("$.totalPages").value(2));
    fetch("/products?search=beam").andExpect(jsonPath("$.items[*].sku", contains("SKU-20193")));
    fetch("/products?search=%25").andExpect(jsonPath("$.totalItems").value(0));
    fetch("/products/SKU-20193").andExpect(jsonPath("$.name").value("Steel Pallet Rack Beam")).andExpect(jsonPath("$.unitCost").value(60.0));
  }

  @Test
  void currentStockKeepsUnknownDifferentFromZero() throws Exception {
    fetch("/inventory?sku=SKU-20193").andExpect(jsonPath("$.totalItems").value(2))
        .andExpect(jsonPath("$.items[0].zone").value("PCK")).andExpect(jsonPath("$.items[0].quantity").value(nullValue()))
        .andExpect(jsonPath("$.items[0].openingQuantity").value(nullValue())).andExpect(jsonPath("$.items[0].version").value(0))
        .andExpect(jsonPath("$.items[1].zone").value("STO-B")).andExpect(jsonPath("$.items[1].quantity").value(308));
    fetch("/inventory?zone=STO-B&page=1").andExpect(jsonPath("$.items", hasSize(0))).andExpect(jsonPath("$.totalItems").value(1));
  }

  @Test
  void transactionsArePagedFilteredAndPinned() throws Exception {
    var first = fetch("/transactions?sku=SKU-20193&size=2").andExpect(jsonPath("$.totalItems").value(4))
        .andExpect(jsonPath("$.items[*].transactionId", contains("TX-88219", "TX-88214"))).andReturn();
    long through = ((Number) value(first, "$.throughSequence")).longValue();
    fetch("/transactions?sku=SKU-20193&size=2&page=1&throughSequence=" + through)
        .andExpect(jsonPath("$.items[*].transactionId", contains("TX-88213", "OPEN-B")));
    fetch("/transactions?type=adjustment&order=oldest").andExpect(jsonPath("$.items[*].transactionId", contains("TX-88213", "TX-88214")));
    fetch("/transactions?documentRef=ADJ-8821").andExpect(jsonPath("$.totalItems").value(2));
    fetch("/transactions?occurredFrom=2026-11-01T00:20:00Z").andExpect(jsonPath("$.items[*].transactionId", contains("TX-88219")));
    fetch("/transactions?facility=zzz").andExpect(jsonPath("$.totalItems").value(0));
    fetch("/transactions/TX-88214").andExpect(jsonPath("$.transaction.quantity").value(-86)).andExpect(jsonPath("$.balanceBefore").value(434))
        .andExpect(jsonPath("$.balanceAfter").value(348));
    fetch("/transactions/TX-1").andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("NOT_FOUND"));
  }

  @Test
  void historyAtAnEarlierPoint() throws Exception {
    fetch("/inventory/history?sku=SKU-20193&beforeTransaction=TX-88214").andExpect(jsonPath("$.total").value(434));
    fetch("/inventory/history?sku=SKU-20193&opening=true").andExpect(jsonPath("$.total").value(520));
    fetch("/inventory/history?sku=SKU-20193&recordedAt=2026-11-01T00:10:30Z").andExpect(jsonPath("$.total").value(434));
    fetch("/inventory/history?sku=SKU-20193").andExpect(jsonPath("$.total").value(308))
        .andExpect(jsonPath("$.positions.items[0].quantity").value(308));
    fetch("/inventory/retrospective?facility=rtm&zone=STO-B&sku=SKU-20193&afterTransaction=TX-88214")
        .andExpect(jsonPath("$.recorded").value(348)).andExpect(jsonPath("$.corrected").value(348));
    fetch("/inventory/history?beforeTransaction=TX-1").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_BOUNDARY"));
    fetch("/inventory/history?opening=true&sequence=1").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
        .andExpect(jsonPath("$.details.problem").isNotEmpty());
  }

  @Test
  void incidentsDuplicatesAndAssessment() throws Exception {
    fetch("/incidents?status=open").andExpect(jsonPath("$.items[0].incidentRef").value("INC-4471"))
        .andExpect(jsonPath("$.items[0].status").value("OPEN"));
    fetch("/incidents?status=compensated").andExpect(jsonPath("$.totalItems").value(0));
    fetch("/duplicate-candidates").andExpect(jsonPath("$.items[0].originalTransactionId").value("TX-88213"))
        .andExpect(jsonPath("$.items[0].duplicateTransactionId").value("TX-88214"));
    fetch("/incidents/INC-4471/recovery-assessment").andExpect(jsonPath("$.beforeQuantity").value(308)).andExpect(jsonPath("$.afterQuantity").value(394));
  }

  @Test
  void invalidValuesAreReportedByFieldWithoutEchoingThem() throws Exception {
    fetch("/products?size=1000").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
        .andExpect(jsonPath("$.fieldErrors[0].field").value("size"));
    fetch("/transactions?type=teleport").andExpect(status().isBadRequest()).andExpect(jsonPath("$.fieldErrors[0].field").value("type"));
    fetch("/inventory?sku=a'--").andExpect(status().isBadRequest()).andExpect(jsonPath("$.fieldErrors[0].field").value("sku"));
    var bad = fetch("/transactions?page=abc").andExpect(status().isBadRequest()).andReturn();
    assertThat(bad.getResponse().getContentAsString()).doesNotContain("abc").doesNotContain("java.lang");
    fetch("/transactions/..%2F..%2Fetc").andExpect(status().is4xxClientError());
    read(viewer, "/api/v1/organizations/not-a-uuid/inventory").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
  }
}
