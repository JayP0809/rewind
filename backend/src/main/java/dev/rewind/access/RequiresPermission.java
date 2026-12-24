package dev.rewind.access;

import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * The permission a caller needs in the organization named by the route. Every handler under
 * {@code /api/v1/organizations/{organizationId}} must carry it: the authorization interceptor
 * refuses a handler without one, so a new route is closed until its access is decided.
 */
@Documented
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface RequiresPermission {
  Permission value();
}
