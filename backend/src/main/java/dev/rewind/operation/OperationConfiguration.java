package dev.rewind.operation;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
class OperationConfiguration {

  /** No-op in production; tests register a primary replacement. */
  @Bean
  TransactionCheckpoints transactionCheckpoints() {
    return TransactionCheckpoints.NONE;
  }
}
