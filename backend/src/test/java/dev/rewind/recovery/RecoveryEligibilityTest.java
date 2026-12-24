package dev.rewind.recovery;

import static dev.rewind.ledger.EventType.ADJUSTMENT;
import static dev.rewind.ledger.EventType.RECEIPT;
import static org.assertj.core.api.Assertions.assertThat;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.incident.NewIncident;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.operation.RejectionReason;
import dev.rewind.organization.OrganizationContext;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class RecoveryEligibilityTest extends RecoveryTestSupport {

  @Autowired InventoryProjection projection;

  private RecoveryCheck check(RecoveryAssessment a, RecoveryCheck.Code code) {
    return a.checks().stream().filter(c -> c.code() == code).findFirst().orElseThrow();
  }

  @Test
  void theDuplicateIsEligibleAndEveryFigureIsDerivedFromRecords() {
    OrganizationContext org = duplicateIncident();
    RecoveryAssessment a = recovery.assess(org, "INC-4471");
    assertThat(a.eligibility()).isEqualTo(RecoveryEligibility.ELIGIBLE);
    assertThat(a.checks()).hasSize(8);
    assertThat(a.checks().stream().filter(c -> c.code() != RecoveryCheck.Code.PHYSICAL_EVIDENCE)).allMatch(RecoveryCheck::passed);
    assertThat(a.originalTransactionId()).isEqualTo("TX-88213");
    assertThat(a.flaggedTransactionId()).isEqualTo("TX-88214");
    assertThat(a.proposedTransactionId()).isEqualTo("TX-C88214");
    assertThat(a.compensationQuantity()).isEqualTo(86);
    assertThat(a.beforeQuantity()).isEqualTo(308);
    assertThat(a.afterQuantity()).isEqualTo(394);
    assertThat(a.preservedTransactionIds()).containsExactly("TX-88219");
    assertThat(a.positionVersion()).isEqualTo(sequenceOf(org, "TX-88219"));
    assertThat(a.planDigest()).matches("^[0-9a-f]{64}$");
    assertThat(a.evidence().state()).isEqualTo(Evidence.State.MISSING);
    assertThat(check(a, RecoveryCheck.Code.PHYSICAL_EVIDENCE).outcome()).isEqualTo(RecoveryCheck.Outcome.NOT_EVALUATED);
    assertThat(a.limitations().getFirst()).contains("acknowledge the missing evidence");
    assertThat(detector.pairs(org)).singleElement().satisfies(p -> {
      assertThat(p.originalTransactionId()).isEqualTo("TX-88213");
      assertThat(p.duplicateTransactionId()).isEqualTo("TX-88214");
      assertThat(p.compensated()).isFalse();
    });
  }

  @Test
  void aSkuCountCorroboratesOrContradictsAndZoneCountsNeverDecide() {
    OrganizationContext corroborated = duplicateIncident();
    skuCount(corroborated, "CC-B-1", 394, 30);
    RecoveryAssessment c = recovery.assess(corroborated, "INC-4471");
    assertThat(c.eligibility()).isEqualTo(RecoveryEligibility.ELIGIBLE);
    assertThat(c.evidence().state()).isEqualTo(Evidence.State.CORROBORATES);
    assertThat(c.evidence().variance()).isEqualTo(86);

    OrganizationContext contradicted = duplicateIncident();
    skuCount(contradicted, "CC-B-1", 300, 30);
    RecoveryAssessment d = recovery.assess(contradicted, "INC-4471");
    assertThat(d.eligibility()).isEqualTo(RecoveryEligibility.NEEDS_REVIEW);
    assertThat(d.planDigest()).isNull();
    assertThat(check(d, RecoveryCheck.Code.PHYSICAL_EVIDENCE).outcome()).isEqualTo(RecoveryCheck.Outcome.FAILED);
    assertThat(preview(contradicted).previewId()).as("no approvable preview is issued").isNull();
    assertThat(rows("recovery_preview", contradicted)).isZero();

    OrganizationContext zoneOnly = duplicateIncident();
    counts.record(zoneOnly, dev.rewind.evidence.NewPhysicalCount.wholeZone("CC-Z-1", "rtm", "STO-B", 1, at(30), "Whole zone"), at(30));
    RecoveryAssessment z = recovery.assess(zoneOnly, "INC-4471");
    assertThat(z.eligibility()).isEqualTo(RecoveryEligibility.ELIGIBLE);
    assertThat(z.evidence().state()).as("a zone count is never attributed to one SKU").isEqualTo(Evidence.State.MISSING);
    assertThat(z.evidence().zoneCountsAfterFlagged()).singleElement().satisfies(zc -> {
      assertThat(zc.countRef()).isEqualTo("CC-Z-1");
      assertThat(zc.zoneLedgerTotal()).isEqualTo(308);
      assertThat(zc.variance()).isEqualTo(1 - 308);
    });
  }

  @Test
  void checksThatFailOrCannotBeEvaluatedMakeItIneligible() {
    // Different documents: not the duplicate shape, and the detector does not pair them.
    OrganizationContext org = newWarehouse();
    store.importHistory(org, List.of(opening("OPEN-B", BEAMS, 520),
        recorded(NewInventoryEvent.movement("TX-1", ADJUSTMENT, BEAMS, -86, "ADJ-1", at(10), "T"), at(10)),
        recorded(NewInventoryEvent.movement("TX-2", ADJUSTMENT, BEAMS, -86, "ADJ-2", at(11), "T"), at(11))));
    incidents.record(org, new NewIncident("INC-1", "Suspected duplicate", BEAMS, "TX-1", "TX-2", at(20), "Manual review", List.of()));
    RecoveryAssessment a = recovery.assess(org, "INC-1");
    assertThat(a.eligibility()).isEqualTo(RecoveryEligibility.NOT_ELIGIBLE);
    assertThat(check(a, RecoveryCheck.Code.DUPLICATE_SHAPE).passed()).isFalse();
    assertThat(check(a, RecoveryCheck.Code.DETECTOR_CONFIRMS).passed()).isFalse();

    // Same document, but more than five minutes apart: the detector does not confirm.
    OrganizationContext late = newWarehouse();
    store.importHistory(late, List.of(opening("OPEN-B", BEAMS, 520),
        recorded(NewInventoryEvent.movement("TX-1", ADJUSTMENT, BEAMS, -86, "ADJ-1", at(10), "T"), at(10)),
        recorded(NewInventoryEvent.movement("TX-2", ADJUSTMENT, BEAMS, -86, "ADJ-1", at(16), "T"), at(16))));
    incidents.record(late, new NewIncident("INC-1", "Suspected duplicate", BEAMS, "TX-1", "TX-2", at(20), "Manual review", List.of()));
    RecoveryAssessment l = recovery.assess(late, "INC-1");
    assertThat(check(l, RecoveryCheck.Code.DUPLICATE_SHAPE).passed()).isTrue();
    assertThat(check(l, RecoveryCheck.Code.DETECTOR_CONFIRMS).passed()).isFalse();
    assertThat(l.eligibility()).isEqualTo(RecoveryEligibility.NOT_ELIGIBLE);

    // No opening balance: before and after are unknown, so non-negativity cannot be evaluated.
    OrganizationContext unknown = newWarehouse();
    store.importHistory(unknown, List.of(
        recorded(NewInventoryEvent.movement("TX-1", ADJUSTMENT, BEAMS, -86, "ADJ-1", at(10), "T"), at(10)),
        recorded(NewInventoryEvent.movement("TX-2", ADJUSTMENT, BEAMS, -86, "ADJ-1", at(11), "T"), at(11))));
    incidents.record(unknown, new NewIncident("INC-1", "Suspected duplicate", BEAMS, "TX-1", "TX-2", at(20), "Manual review", List.of()));
    RecoveryAssessment u = recovery.assess(unknown, "INC-1");
    assertThat(u.eligibility()).isEqualTo(RecoveryEligibility.NOT_ELIGIBLE);
    assertThat(check(u, RecoveryCheck.Code.OPENING_KNOWN).passed()).isFalse();
    assertThat(check(u, RecoveryCheck.Code.RESULT_NOT_NEGATIVE).outcome()).isEqualTo(RecoveryCheck.Outcome.NOT_EVALUATED);
    assertThat(u.beforeQuantity()).isNull();

    // The compensation id is already used by an unrelated posting.
    OrganizationContext taken = duplicateIncident();
    store.append(taken, NewInventoryEvent.movement("TX-C88214", RECEIPT, LINERS, 1, "PO-X", Instant.now().minusSeconds(30), "T"));
    assertThat(check(recovery.assess(taken, "INC-4471"), RecoveryCheck.Code.COMPENSATION_ID_AVAILABLE).passed()).isFalse();
    assertThat(recovery.assess(taken, "INC-4471").eligibility()).isEqualTo(RecoveryEligibility.NOT_ELIGIBLE);
  }

  @Test
  void aCompensatedIncidentIsAlreadyRecoveredAndUnknownIncidentsAreNotFound() {
    OrganizationContext org = duplicateIncident();
    store.append(org, NewInventoryEvent.compensation("TX-C88214", "TX-88214", BEAMS, 86, "RCV-INC-4471", Instant.now().minusSeconds(30), "Imported"));
    RecoveryAssessment a = recovery.assess(org, "INC-4471");
    assertThat(a.eligibility()).isEqualTo(RecoveryEligibility.ALREADY_RECOVERED);
    assertThat(a.compensationTransactionId()).isEqualTo("TX-C88214");
    assertThat(detector.pairs(org)).singleElement().satisfies(p -> assertThat(p.compensated()).isTrue());
    assertRejected(() -> recovery.assess(org, "INC-9999"), RejectionReason.NOT_FOUND);
    OrganizationContext other = newWarehouse();
    assertRejected(() -> recovery.assess(other, "INC-4471"), RejectionReason.NOT_FOUND);
  }

  @Test
  void previewingChangesNoBusinessState() {
    OrganizationContext org = duplicateIncident();
    var balances = projection.balances(org, InventoryScope.ALL);
    long events = rows("inventory_event", org);
    long sequence = store.currentSequence(org);
    RecoveryPreview p = preview(org);
    assertThat(p.previewId()).isNotNull();
    assertThat(p.planDigest()).isEqualTo(p.assessment().planDigest());
    assertThat(p.expiresAt()).isAfter(p.createdAt());
    assertThat(projection.balances(org, InventoryScope.ALL)).isEqualTo(balances);
    assertThat(rows("inventory_event", org)).isEqualTo(events);
    assertThat(store.currentSequence(org)).isEqualTo(sequence);
    assertThat(incidents.find(org, "INC-4471").orElseThrow().status()).isEqualTo(dev.rewind.incident.IncidentRecord.Status.OPEN);
    assertThat(rows("recovery_record", org) + rows("audit_event", org) + rows("idempotency_record", org)).isZero();
    assertThat(preview(org).planDigest()).as("same state, same plan").isEqualTo(p.planDigest());
  }
}
