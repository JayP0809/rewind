package dev.rewind.concurrency;

import static dev.rewind.ledger.EventType.RECEIPT;
import static dev.rewind.ledger.EventType.SALE;
import static dev.rewind.support.Concurrency.awaitLockWaiters;
import static dev.rewind.support.Concurrency.race;
import static org.assertj.core.api.Assertions.assertThat;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.PositionRef;
import dev.rewind.evidence.NewPhysicalCount;
import dev.rewind.evidence.PhysicalCountService;
import dev.rewind.inventory.FactOutcome;
import dev.rewind.inventory.InventoryOperations;
import dev.rewind.inventory.MovementCommand;
import dev.rewind.inventory.MovementOutcome;
import dev.rewind.inventory.RecordFact;
import dev.rewind.ledger.InventoryProjection;
import dev.rewind.ledger.NewInventoryEvent;
import dev.rewind.ledger.StreamLock;
import dev.rewind.operation.OperationContext;
import dev.rewind.operation.OperationRejectedException;
import dev.rewind.operation.RejectionReason;
import dev.rewind.operation.RejectionRecorder;
import dev.rewind.operation.TransactionCheckpoints.Point;
import dev.rewind.operation.TrustedActor;
import dev.rewind.organization.OrganizationContext;
import dev.rewind.recovery.RecoveryApproval;
import dev.rewind.recovery.RecoveryOutcome;
import dev.rewind.recovery.RecoveryPreview;
import dev.rewind.recovery.RecoveryPreviewService;
import dev.rewind.recovery.RecoveryService;
import dev.rewind.support.Concurrency;
import dev.rewind.support.Concurrency.Result;
import dev.rewind.support.PostgresTestBase;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Real concurrency against PostgreSQL: every operation runs on its own thread, with its own
 * connection and transaction. Races start together through a barrier and are repeated; ordered
 * scenarios pause a transaction inside its locks and confirm in pg_stat_activity that the other
 * one is really blocked. Every wait is bounded, and each test has a timeout.
 */
@Timeout(value = 120, unit = TimeUnit.SECONDS)
class ConcurrentOperationsTest extends PostgresTestBase {

  static final int THREADS = 8;
  static final int RACE_REPEATS = 20;
  static final int RECOVERY_REPEATS = 15;
  static final TrustedActor CLERK = TrustedActor.test("Concurrent clerk");
  static final List<String> REPORT = Collections.synchronizedList(new ArrayList<>());

  @Autowired InventoryOperations operations;
  @Autowired RecoveryService recovery;
  @Autowired RecoveryPreviewService previews;
  @Autowired InventoryProjection projection;
  @Autowired PhysicalCountService counts;
  @Autowired RejectionRecorder rejections;
  @Autowired StreamLock streamLock;
  @Autowired PlatformTransactionManager transactions;

  private final ExecutorService pool = Executors.newFixedThreadPool(4);
  private final List<OrganizationContext> touched = new ArrayList<>();

  @AfterEach
  void cleanUp() {
    pool.shutdownNow();
    touched.forEach(checkpoints::clear);
  }

  @AfterAll
  static void writeReport() throws IOException {
    Files.createDirectories(Path.of("target"));
    Files.write(Path.of("target", "concurrency-report.txt"), REPORT);
  }

  private OrganizationContext org() {
    OrganizationContext org = duplicateIncident();
    touched.add(org);
    return org;
  }

  private long beams(OrganizationContext org) {
    return projection.balances(org, InventoryScope.of(BEAMS)).getFirst().quantity();
  }

  private long version(OrganizationContext org, PositionRef ref) {
    return projection.balances(org, InventoryScope.of(ref)).getFirst().lastSequence();
  }

  private static MovementCommand sale(String key, String id, int units, long version) {
    return new MovementCommand(key, id, SALE, BEAMS, -units, "SO-" + id, null, version);
  }

  private long compensations(OrganizationContext org) {
    return jdbc.sql("select count(*) from inventory_event where organization_id = ? and event_type = 'compensation'").param(org.organizationId())
        .query(Long.class).single();
  }

  private static RejectionReason reason(Result<?> r) {
    return r.error() instanceof OperationRejectedException e ? e.reason() : null;
  }

  private static void report(String scenario, int attempts, long successes, long conflicts, long duplicates, List<? extends Result<?>> results, String note) {
    List<Long> nanos = results.stream().map(Result::nanos).sorted().toList();
    REPORT.add(String.format(java.util.Locale.ROOT, "%s | attempts=%d successes=%d expected-conflicts=%d duplicate-effects=%d | median=%sms max=%sms | %s",
        scenario, attempts, successes, conflicts, duplicates, Concurrency.millis(nanos.get(nanos.size() / 2)), Concurrency.millis(nanos.getLast()), note));
  }

  // ---------------------------------------------------------------- A and B

  @Test
  void a_twoCommandsWithTheSameVersionOnOnePosition_oneWinsTheOtherIsStale() throws Exception {
    // Ordered: T1 holds the stream lock; T2 is proven to be blocked on it in PostgreSQL; then T1 commits.
    OrganizationContext org = org();
    long v0 = version(org, BEAMS);
    var gate = checkpoints.pauseOnce(org, InventoryOperations.EXECUTE_MOVEMENT, Point.STREAM_LOCKED);
    Future<Result<MovementOutcome>> first = Concurrency.start(pool, () -> operations.executeMovement(OperationContext.of(org, CLERK), sale("a-key-00001", "TX-A1", 5, v0)));
    gate.awaitReached();
    Future<Result<MovementOutcome>> second = Concurrency.start(pool, () -> operations.executeMovement(OperationContext.of(org, CLERK), sale("a-key-00002", "TX-A2", 7, v0)));
    awaitLockWaiters(1);
    gate.release();
    Result<MovementOutcome> r1 = first.get(20, TimeUnit.SECONDS);
    Result<MovementOutcome> r2 = second.get(20, TimeUnit.SECONDS);
    assertThat(r1.ok()).isTrue();
    assertThat(reason(r2)).isEqualTo(RejectionReason.VERSION_CONFLICT);
    assertThat(((OperationRejectedException) r2.error()).details()).containsEntry("expectedVersion", v0).containsEntry("currentVersion", r1.value().sequence());
    assertThat(beams(org)).isEqualTo(303);
    // B: the stale request left no trace but its rejection evidence.
    assertThat(store.find(org, "TX-A2")).isEmpty();
    assertThat(rejections.rejections(org)).extracting(RejectionRecorder.Rejection::reason).containsExactly("VERSION_CONFLICT");

    // Unordered race, repeated.
    List<Result<MovementOutcome>> all = new ArrayList<>();
    for (int i = 0; i < RACE_REPEATS; i++) {
      OrganizationContext o = org();
      long v = version(o, BEAMS);
      var results = race(List.<Callable<MovementOutcome>>of(
          () -> operations.executeMovement(OperationContext.of(o, CLERK), sale("a-race-0001", "TX-R1", 5, v)),
          () -> operations.executeMovement(OperationContext.of(o, CLERK), sale("a-race-0002", "TX-R2", 7, v))));
      assertThat(results.stream().filter(Result::ok)).hasSize(1);
      assertThat(results.stream().filter(r -> reason(r) == RejectionReason.VERSION_CONFLICT)).hasSize(1);
      int won = results.stream().filter(Result::ok).findFirst().orElseThrow().value().transactionId().equals("TX-R1") ? 5 : 7;
      assertThat(beams(o)).isEqualTo(308 - won);
      assertThat(rows("inventory_event", o)).isEqualTo(6);
      all.addAll(results);
    }
    report("A same-version commands", 2 * RACE_REPEATS, all.stream().filter(Result::ok).count(),
        all.stream().filter(r -> reason(r) == RejectionReason.VERSION_CONFLICT).count(), 0, all, RACE_REPEATS + " races of 2, plus 1 ordered run");
  }

  // ---------------------------------------------------------------- C and D

  @Test
  void c_sameKeySamePayload_oneEffectAndEveryCallerGetsItsResult() throws Exception {
    List<Result<MovementOutcome>> all = new ArrayList<>();
    for (int i = 0; i < RACE_REPEATS; i++) {
      OrganizationContext o = org();
      long v = version(o, BEAMS);
      List<Callable<MovementOutcome>> tasks = new ArrayList<>();
      for (int t = 0; t < THREADS; t++) tasks.add(() -> operations.executeMovement(OperationContext.of(o, CLERK), sale("c-same-key-1", "TX-C1", 4, v)));
      var results = race(tasks);
      assertThat(results).allMatch(Result::ok);
      assertThat(results.stream().filter(r -> !r.value().replayed())).hasSize(1);
      assertThat(results.stream().map(r -> r.value().sequence()).distinct()).hasSize(1);
      assertThat(rows("inventory_event", o)).isEqualTo(6);
      assertThat(rows("idempotency_record", o)).isEqualTo(1);
      assertThat(rows("audit_event", o)).isEqualTo(1);
      assertThat(beams(o)).isEqualTo(304);
      all.addAll(results);
    }
    report("C same key, same payload", THREADS * RACE_REPEATS, all.size(), 0, 0, all, "1 effect per race; the others replayed it");
  }

  @Test
  void d_sameKeyConflictingPayloads_oneEffectWhicheverWins() throws Exception {
    List<Result<MovementOutcome>> all = new ArrayList<>();
    AtomicInteger smallWins = new AtomicInteger();
    for (int i = 0; i < RACE_REPEATS; i++) {
      OrganizationContext o = org();
      long v = version(o, BEAMS);
      List<Callable<MovementOutcome>> tasks = new ArrayList<>();
      for (int t = 0; t < THREADS; t++) {
        int units = t % 2 == 0 ? 1 : 2;
        tasks.add(() -> operations.executeMovement(OperationContext.of(o, CLERK), sale("d-same-key-1", "TX-D1", units, v)));
      }
      var results = race(tasks);
      var winner = results.stream().filter(r -> r.ok() && !r.value().replayed()).toList();
      assertThat(winner).hasSize(1);
      int won = (int) (308 - winner.getFirst().value().balanceAfter());
      if (won == 1) smallWins.incrementAndGet();
      for (int t = 0; t < THREADS; t++) {
        int units = t % 2 == 0 ? 1 : 2;
        if (units == won) assertThat(results.get(t).ok()).as("same payload as the winner").isTrue();
        else assertThat(reason(results.get(t))).as("conflicting payload").isEqualTo(RejectionReason.IDEMPOTENCY_CONFLICT);
      }
      assertThat(store.find(o, "TX-D1").orElseThrow().quantity()).isEqualTo(-won);
      assertThat(rows("inventory_event", o)).isEqualTo(6);
      all.addAll(results);
    }
    report("D same key, conflicting payloads", THREADS * RACE_REPEATS, all.stream().filter(Result::ok).count(),
        all.stream().filter(r -> reason(r) == RejectionReason.IDEMPOTENCY_CONFLICT).count(), 0, all,
        "payload A won " + smallWins.get() + " of " + RACE_REPEATS + " races, payload B the rest");
  }

  // ---------------------------------------------------------------- E and F

  @Test
  void e_concurrentApprovalsWithDifferentKeys_exactlyOneCompensation() throws Exception {
    List<Result<RecoveryOutcome>> all = new ArrayList<>();
    for (int i = 0; i < RECOVERY_REPEATS; i++) {
      OrganizationContext o = org();
      RecoveryPreview p = previews.preview(OperationContext.of(o, CLERK), "INC-4471");
      List<Callable<RecoveryOutcome>> tasks = new ArrayList<>();
      for (int t = 0; t < THREADS; t++) {
        String key = "e-approval-" + t;
        tasks.add(() -> recovery.approve(OperationContext.of(o, TrustedActor.test("Approver " + key)),
            new RecoveryApproval(key, "INC-4471", p.previewId(), p.planDigest(), true)));
      }
      var results = race(tasks);
      assertThat(results.stream().filter(Result::ok)).hasSize(1);
      assertThat(results.stream().filter(r -> !r.ok())).allSatisfy(r -> assertThat(reason(r)).isEqualTo(RejectionReason.ALREADY_RECOVERED));
      assertThat(compensations(o)).isEqualTo(1);
      assertThat(rows("recovery_record", o)).isEqualTo(1);
      assertThat(rows("audit_event", o)).isEqualTo(2);
      assertThat(beams(o)).isEqualTo(394);
      all.addAll(results);
    }
    report("E approvals, different keys", THREADS * RECOVERY_REPEATS, all.stream().filter(Result::ok).count(),
        all.stream().filter(r -> reason(r) == RejectionReason.ALREADY_RECOVERED).count(), 0, all, "exactly 1 compensation per incident");
  }

  @Test
  void f_concurrentApprovalsWithTheSameKey_oneCompensationAndOneOutcome() throws Exception {
    List<Result<RecoveryOutcome>> all = new ArrayList<>();
    for (int i = 0; i < RECOVERY_REPEATS; i++) {
      OrganizationContext o = org();
      RecoveryPreview p = previews.preview(OperationContext.of(o, CLERK), "INC-4471");
      List<Callable<RecoveryOutcome>> tasks = new ArrayList<>();
      for (int t = 0; t < THREADS; t++) {
        tasks.add(() -> recovery.approve(OperationContext.of(o, CLERK), new RecoveryApproval("f-approval-key", "INC-4471", p.previewId(), p.planDigest(), true)));
      }
      var results = race(tasks);
      assertThat(results).allMatch(Result::ok);
      assertThat(results.stream().filter(r -> !r.value().replayed())).hasSize(1);
      assertThat(results.stream().map(r -> r.value().recoveryId()).distinct()).hasSize(1);
      assertThat(compensations(o)).isEqualTo(1);
      assertThat(rows("idempotency_record", o)).isEqualTo(1);
      all.addAll(results);
    }
    report("F approvals, same key", THREADS * RECOVERY_REPEATS, all.size(), 0, 0, all, "every caller received the one committed outcome");
  }

  // ---------------------------------------------------------------- G

  @Test
  void g_aPostingCommittedWhileAnApprovalWaits_makesThePreviewStale() throws Exception {
    OrganizationContext org = org();
    RecoveryPreview p = previews.preview(OperationContext.of(org, CLERK), "INC-4471");
    var gate = checkpoints.pauseOnce(org, InventoryOperations.EXECUTE_MOVEMENT, Point.EFFECT_APPENDED);
    var posting = Concurrency.start(pool, () -> operations.executeMovement(OperationContext.of(org, CLERK), sale("g-sale-0001", "TX-G1", 3, version(org, BEAMS))));
    gate.awaitReached();
    var approval = Concurrency.start(pool, () -> recovery.approve(OperationContext.of(org, CLERK),
        new RecoveryApproval("g-approval-1", "INC-4471", p.previewId(), p.planDigest(), true)));
    awaitLockWaiters(1);
    gate.release();
    assertThat(posting.get(20, TimeUnit.SECONDS).ok()).isTrue();
    Result<RecoveryOutcome> r = approval.get(20, TimeUnit.SECONDS);
    assertThat(reason(r)).isEqualTo(RejectionReason.STALE_PREVIEW);
    assertThat(compensations(org)).isZero();
    assertThat(beams(org)).isEqualTo(305);
  }

  // ---------------------------------------------------------------- H

  @Test
  void h_organizationsProgressIndependentlyAndStayIsolated() throws Exception {
    OrganizationContext a = org();
    OrganizationContext b = org();
    var gate = checkpoints.pauseOnce(a, InventoryOperations.EXECUTE_MOVEMENT, Point.STREAM_LOCKED);
    var held = Concurrency.start(pool, () -> operations.executeMovement(OperationContext.of(a, CLERK), sale("h-a-key-001", "TX-H1", 1, version(a, BEAMS))));
    gate.awaitReached();
    // While A's lock is held, B commits five operations on the same business identifiers.
    for (int i = 0; i < 5; i++) {
      var out = operations.executeMovement(OperationContext.of(b, CLERK), sale("h-a-key-00" + i, "TX-H" + (i + 1), 1, version(b, BEAMS)));
      assertThat(out.sequence()).isEqualTo(6 + i);
    }
    gate.release();
    assertThat(held.get(20, TimeUnit.SECONDS).value().sequence()).isEqualTo(6);
    assertThat(beams(a)).isEqualTo(307);
    assertThat(beams(b)).isEqualTo(303);

    // Racing writers in four organizations: each keeps its own gapless sequence.
    List<OrganizationContext> orgs = List.of(org(), org(), org(), org());
    List<Callable<FactOutcome>> tasks = new ArrayList<>();
    for (int t = 0; t < THREADS; t++) {
      OrganizationContext o = orgs.get(t % 4);
      int n = t;
      tasks.add(() -> operations.recordFact(OperationContext.of(o, CLERK), new RecordFact("h-fact-key-" + n,
          NewInventoryEvent.movement("TX-HF" + n, RECEIPT, LINERS, 1, "PO-HF" + n, Instant.now().minusSeconds(60), "Dock scanner"))));
    }
    var results = race(tasks);
    assertThat(results).allMatch(Result::ok);
    for (OrganizationContext o : orgs) {
      assertThat(jdbc.sql("select array_agg(sequence order by sequence)::text from inventory_event where organization_id = ?").param(o.organizationId())
          .query(String.class).single()).isEqualTo("{1,2,3,4,5,6,7}");
    }
    report("H four organizations", THREADS, results.size(), 0, 0, results, "a paused organization did not delay another (5 commits while it held its lock)");
  }

  // ---------------------------------------------------------------- M

  @Test
  void m_mixedConcurrentWritesKeepTheRecordedOrderGaplessAndMonotonic() throws Exception {
    OrganizationContext org = org();
    RecoveryPreview p = previews.preview(OperationContext.of(org, CLERK), "INC-4471");
    List<Callable<Object>> tasks = new ArrayList<>();
    for (int t = 0; t < 6; t++) {
      int thread = t;
      tasks.add(() -> {
        for (int i = 0; i < 10; i++) {
          PositionRef where = (thread + i) % 2 == 0 ? LINERS : BEAMS_ON_PICK_FACE;
          operations.recordFact(OperationContext.of(org, CLERK), new RecordFact("m-fact-" + thread + "-" + i,
              NewInventoryEvent.movement("TX-M" + thread + "x" + i, RECEIPT, where, 1, "PO-M" + thread + "x" + i, Instant.now().minusSeconds(60), "Dock")));
        }
        return null;
      });
    }
    tasks.add(() -> {
      for (int i = 0; i < 5; i++) {
        counts.record(org, NewPhysicalCount.wholeZone("CC-M" + i, "rtm", "PCK", 40 + i, Instant.now().minusSeconds(30), "Whole zone (fictional)"));
      }
      return null;
    });
    tasks.add(() -> recovery.approve(OperationContext.of(org, CLERK), new RecoveryApproval("m-approval-1", "INC-4471", p.previewId(), p.planDigest(), true)));
    var results = race(tasks);
    assertThat(results).allMatch(Result::ok);
    long n = rows("inventory_event", org);
    assertThat(n).isEqualTo(5 + 60 + 1);
    assertThat(jdbc.sql("select count(*) = max(sequence) and min(sequence) = 1 from inventory_event where organization_id = ?").param(org.organizationId())
        .query(Boolean.class).single()).as("gapless").isTrue();
    assertThat(jdbc.sql("""
            select count(*) from (select recorded_at < lag(recorded_at) over (order by sequence) as backwards from inventory_event where organization_id = ?) x
            where backwards""").param(org.organizationId()).query(Long.class).single()).as("recorded time never goes backwards").isZero();
    assertThat(store.currentSequence(org)).isEqualTo(n);
    assertThat(projection.inconsistentPositions(org)).isEmpty();
    assertThat(compensations(org)).isEqualTo(1);
    report("M mixed writers, one organization", 6 * 10 + 5 + 1, 66, 0, 0, results, "sequence 1.." + n + " gapless, recorded_at monotonic");
  }

  // ---------------------------------------------------------------- lock timeout and deadlock

  @Test
  void aLockWaitLongerThanTheTimeoutFailsRetryablyWithNothingCommitted() throws Exception {
    OrganizationContext org = org();
    var gate = checkpoints.pauseOnce(org, InventoryOperations.RECORD_FACT, Point.STREAM_LOCKED);
    var event = NewInventoryEvent.movement("TX-LT2", RECEIPT, LINERS, 2, "PO-LT2", Instant.now().minusSeconds(60), "Dock");
    var holder = Concurrency.start(pool, () -> operations.recordFact(OperationContext.of(org, CLERK),
        new RecordFact("lt-key-0001", NewInventoryEvent.movement("TX-LT1", RECEIPT, LINERS, 1, "PO-LT1", Instant.now().minusSeconds(60), "Dock"))));
    gate.awaitReached();
    Result<FactOutcome> waited = Concurrency.start(pool, () -> operations.recordFact(OperationContext.of(org, CLERK), new RecordFact("lt-key-0002", event)))
        .get(20, TimeUnit.SECONDS);
    gate.release();
    assertThat(holder.get(20, TimeUnit.SECONDS).ok()).isTrue();
    assertThat(reason(waited)).isEqualTo(RejectionReason.DATABASE_CONTENTION);
    assertThat(((OperationRejectedException) waited.error()).retryable()).isTrue();
    assertThat(waited.nanos()).isGreaterThanOrEqualTo(TimeUnit.SECONDS.toNanos(9));
    assertThat(store.find(org, "TX-LT2")).isEmpty();
    assertThat(rejections.rejections(org)).singleElement().satisfies(r -> {
      assertThat(r.reason()).isEqualTo("DATABASE_CONTENTION");
      assertThat(r.detailsJson()).contains("55P03");
    });
    // The identical request, retried, now succeeds: the timed-out attempt stored nothing under its key.
    assertThat(operations.recordFact(OperationContext.of(org, CLERK), new RecordFact("lt-key-0002", event)).replayed()).isFalse();
    report("Lock timeout", 1, 0, 1, 0, List.of(waited), "waited " + Concurrency.millis(waited.nanos()) + " ms, then failed retryably (lock_timeout 10 s)");
  }

  @Test
  void aDeadlockAbortsOneTransactionCompletelyAndTheOtherCommits() throws Exception {
    // No Rewind operation locks two organizations; this test does it on purpose to show what PostgreSQL does if a future path did.
    OrganizationContext a = org();
    OrganizationContext b = org();
    CyclicBarrier bothHoldOne = new CyclicBarrier(2);
    TransactionTemplate tx = new TransactionTemplate(transactions);
    Callable<String> aThenB = () -> tx.execute(s -> {
      streamLock.lock(a);
      store.append(a, NewInventoryEvent.movement("TX-DL-A", RECEIPT, LINERS, 1, "PO-DL", Instant.now().minusSeconds(60), "Test"));
      await(bothHoldOne);
      streamLock.lock(b);
      store.append(b, NewInventoryEvent.movement("TX-DL-A", RECEIPT, LINERS, 1, "PO-DL", Instant.now().minusSeconds(60), "Test"));
      return "a-then-b";
    });
    Callable<String> bThenA = () -> tx.execute(s -> {
      streamLock.lock(b);
      store.append(b, NewInventoryEvent.movement("TX-DL-B", RECEIPT, LINERS, 1, "PO-DL", Instant.now().minusSeconds(60), "Test"));
      await(bothHoldOne);
      streamLock.lock(a);
      store.append(a, NewInventoryEvent.movement("TX-DL-B", RECEIPT, LINERS, 1, "PO-DL", Instant.now().minusSeconds(60), "Test"));
      return "b-then-a";
    });
    var results = race(List.of(aThenB, bThenA));
    assertThat(results.stream().filter(Result::ok)).hasSize(1);
    Result<String> loser = results.stream().filter(r -> !r.ok()).findFirst().orElseThrow();
    assertThat(loser.error()).isInstanceOf(ConcurrencyFailureException.class);
    assertThat(String.valueOf(loser.error().getMessage())).containsIgnoringCase("deadlock");
    String winner = results.stream().filter(Result::ok).findFirst().orElseThrow().value();
    String won = winner.equals("a-then-b") ? "TX-DL-A" : "TX-DL-B";
    String lost = won.equals("TX-DL-A") ? "TX-DL-B" : "TX-DL-A";
    for (OrganizationContext o : List.of(a, b)) {
      assertThat(store.find(o, won)).as("the winner committed in both organizations").isPresent();
      assertThat(store.find(o, lost)).as("nothing of the aborted transaction survives").isEmpty();
      assertThat(store.currentSequence(o)).isEqualTo(6);
      assertThat(projection.inconsistentPositions(o)).isEmpty();
    }
    report("Deadlock (deliberate, two organizations)", 2, 1, 1, 0, results, "PostgreSQL aborted one transaction; its first write was rolled back");
  }

  private static void await(CyclicBarrier barrier) {
    try {
      barrier.await(10, TimeUnit.SECONDS);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }
}
