package dev.rewind.api;

import dev.rewind.access.AccessService;
import dev.rewind.access.OrganizationAccess;
import dev.rewind.platform.config.ConditionalOnSignIn;
import dev.rewind.platform.config.RequiresDatabase;
import dev.rewind.platform.events.ActivitySignal;
import dev.rewind.platform.limits.LimitProperties;
import dev.rewind.platform.limits.PersistentRateLimiter;
import dev.rewind.platform.limits.RateLimiter;
import java.util.List;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.MethodParameter;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Wires the signed-in API: the access interceptor, and {@link OrganizationAccess} as a handler
 * argument. A handler can only receive the access the interceptor proved; nothing in a request
 * can supply or replace it.
 */
@Configuration
@ConditionalOnSignIn
@RequiresDatabase
class ApiWebConfiguration implements WebMvcConfigurer {

  private final ApiSecurityInterceptor interceptor;

  ApiWebConfiguration(AccessService access, RateLimiter limiter, PersistentRateLimiter durable, LimitProperties limits,
      ActivitySignal activity) {
    this.interceptor = new ApiSecurityInterceptor(access, limiter, durable, limits, activity);
    org.springdoc.core.utils.SpringDocUtils.getConfig().addRequestWrapperToIgnore(OrganizationAccess.class);
  }

  @Override
  public void addInterceptors(InterceptorRegistry registry) {
    registry.addInterceptor(interceptor).addPathPatterns("/api/v1/me", "/api/v1/me/**", "/api/v1/organizations/**");
  }

  @Override
  public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
    resolvers.add(new HandlerMethodArgumentResolver() {
      @Override
      public boolean supportsParameter(MethodParameter parameter) {
        return parameter.getParameterType() == OrganizationAccess.class;
      }

      @Override
      public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer container, NativeWebRequest request, WebDataBinderFactory binder) {
        Object granted = request.getAttribute(ApiSecurityInterceptor.ACCESS, RequestAttributes.SCOPE_REQUEST);
        if (granted == null) throw new IllegalStateException("No organization access was established for this request");
        return granted;
      }
    });
  }
}
