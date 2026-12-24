package dev.rewind.platform.limits;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.ObjectMapper;

/** The request size limit, registered here so that narrow web test slices do not pull it in. */
@Configuration
class LimitsConfiguration {

  @Bean
  RequestSizeLimitFilter requestSizeLimitFilter(LimitProperties limits, ObjectMapper json) {
    return new RequestSizeLimitFilter(limits, json);
  }
}
