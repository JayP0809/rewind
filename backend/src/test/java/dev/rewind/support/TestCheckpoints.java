package dev.rewind.support;

import dev.rewind.operation.OperationContext;
import dev.rewind.operation.TransactionCheckpoints;
import dev.rewind.organization.OrganizationContext;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

/**
 * Test control of the transaction checkpoints, scoped to one organization so tests never affect
 * each other: pause a transaction while it holds its locks, or fail it at an exact step.
 */
public class TestCheckpoints implements TransactionCheckpoints {

  @TestConfiguration(proxyBeanMethods = false)
  public static class Config {
    @Bean
    @Primary
    TestCheckpoints testCheckpoints() {
      return new TestCheckpoints();
    }
  }

  private record Key(UUID organization, String operation, Point point) {}

  private final Map<Key, Consumer<OperationContext>> actions = new ConcurrentHashMap<>();

  @Override
  public void reached(Point point, OperationContext context, String operation) {
    Consumer<OperationContext> action = actions.get(new Key(context.organizationId(), operation, point));
    if (action != null) action.accept(context);
  }

  public void on(OrganizationContext org, String operation, Point point, Consumer<OperationContext> action) {
    actions.put(new Key(org.organizationId(), operation, point), action);
  }

  public void clear(OrganizationContext org) {
    actions.keySet().removeIf(k -> k.organization().equals(org.organizationId()));
  }

  /** Makes the next transaction of this organization that reaches the point stop there until released. */
  public Gate pauseOnce(OrganizationContext org, String operation, Point point) {
    Gate gate = new Gate();
    on(org, operation, point, ctx -> {
      if (gate.claim()) gate.holdHere();
    });
    return gate;
  }

  /** A paused transaction: {@link #awaitReached} until it is inside, then {@link #release}. */
  public static final class Gate {
    private final CountDownLatch reached = new CountDownLatch(1);
    private final CountDownLatch released = new CountDownLatch(1);
    private final java.util.concurrent.atomic.AtomicBoolean claimed = new java.util.concurrent.atomic.AtomicBoolean();

    boolean claim() {
      return claimed.compareAndSet(false, true);
    }

    void holdHere() {
      reached.countDown();
      try {
        if (!released.await(20, TimeUnit.SECONDS)) throw new IllegalStateException("gate was never released");
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new IllegalStateException(e);
      }
    }

    public void awaitReached() throws InterruptedException {
      if (!reached.await(10, TimeUnit.SECONDS)) throw new AssertionError("the transaction never reached the checkpoint");
    }

    public void release() {
      released.countDown();
    }
  }
}
