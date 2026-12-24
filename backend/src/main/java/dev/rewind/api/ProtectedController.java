package dev.rewind.api;

import dev.rewind.platform.config.ConditionalOnSignIn;
import dev.rewind.platform.config.RequiresDatabase;
import java.lang.annotation.Documented;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** A signed-in, organization-scoped controller. Exists only when sign-in and the database do. */
@Documented
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
@RestController
@RequestMapping("/api/v1/organizations/{organizationId}")
@ConditionalOnSignIn
@RequiresDatabase
@io.swagger.v3.oas.annotations.Parameter(name = "organizationId", in = io.swagger.v3.oas.annotations.enums.ParameterIn.PATH, required = true,
    description = "The workspace to act in. Membership is checked on every request.")
@interface ProtectedController {}
