package dev.rewind.platform.config;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;

/**
 * Marks a persistence component. It is registered unless rewind.persistence.enabled is false,
 * which only the database-free web and security tests set (application-nodb.yml).
 */
@Target(ElementType.TYPE)
@Retention(RetentionPolicy.RUNTIME)
@Documented
@ConditionalOnProperty(name = "rewind.persistence.enabled", havingValue = "true", matchIfMissing = true)
public @interface RequiresDatabase {}
