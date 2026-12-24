package dev.rewind.recovery;

import dev.rewind.evidence.NewPhysicalCount;
import dev.rewind.evidence.PhysicalCountService;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.TrustedActor;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.support.PostgresTestBase;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Autowired;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

abstract class RecoveryTestSupport extends PostgresTestBase {

  static final TrustedActor APPROVER = TrustedActor.test("Recovery approver");

  @Autowired RecoveryService recovery;
  @Autowired RecoveryPreviewService previews;
  @Autowired RecoveryVerifier verifier;
  @Autowired PhysicalCountService counts;
  @Autowired DuplicatePostingDetector detector;

  RecoveryPreview preview(OrganizationContext org) {
    return previews.preview(OperationContext.of(org, APPROVER), "INC-4471");
  }

  static RecoveryApproval approval(String key, RecoveryPreview p) {
    return new RecoveryApproval(key, "INC-4471", p.previewId(), p.planDigest(), true);
  }

  RecoveryOutcome approve(OrganizationContext org, String key, RecoveryPreview p) {
    return recovery.approve(OperationContext.of(org, APPROVER), approval(key, p));
  }

  /** A SKU-level count of the beams, observed and recorded at the given minute. */
  void skuCount(OrganizationContext org, String ref, int counted, int minute) {
    counts.record(org, new NewPhysicalCount(ref, "rtm", "STO-B", "SKU-20193", counted, at(minute), "Spot count of one SKU (fictional)"), at(minute));
  }

  static void assertRejected(Runnable call, RejectionReason reason) {
    assertRejected(call, reason, e -> {});
  }

  static void assertRejected(Runnable call, RejectionReason reason, Consumer<OperationRejectedException> more) {
    assertThatThrownBy(call::run).isInstanceOfSatisfying(OperationRejectedException.class, e -> {
      assertThat(e.reason()).as(e.getMessage()).isEqualTo(reason);
      more.accept(e);
    });
  }

  /** Nothing of a recovery exists: no compensation, recovery, idempotency or audit record; balance unchanged. */
  void assertNoRecovery(OrganizationContext org, long expectedBalance) {
    assertThat(store.find(org, "TX-C88214")).isEmpty();
    assertThat(rows("recovery_record", org)).isZero();
    assertThat(rows("idempotency_record", org)).isZero();
    assertThat(rows("audit_event", org)).isZero();
    assertThat(jdbc.sql("""
            select b.quantity from inventory_balance b join inventory_event e on e.organization_id = b.organization_id and e.position_id = b.position_id
            where b.organization_id = ? and e.transaction_id = 'TX-88214'""").param(org.organizationId()).query(Long.class).single()).isEqualTo(expectedBalance);
  }
}
