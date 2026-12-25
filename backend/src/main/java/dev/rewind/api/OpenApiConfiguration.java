package dev.rewind.api;

import dev.rewind.platform.api.ApiError;
import io.swagger.v3.core.converter.ModelConverters;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.MediaType;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** The written description of the API. It is generated from the controllers and contains no data. */
@Configuration
@ConditionalOnProperty(name = "rewind.api-docs.enabled", havingValue = "true")
class OpenApiConfiguration {

  private static final String BEARER = "sessionToken";

  private static final Map<String, String> REFUSALS = new LinkedHashMap<>();

  static {
    REFUSALS.put("400", "The request is malformed or has invalid values");
    REFUSALS.put("401", "No valid session token");
    REFUSALS.put("403", "Not a member of this workspace, or the role does not allow it (the two look the same)");
    REFUSALS.put("404", "No such record in this workspace");
    REFUSALS.put("409", "Conflicts with the current state: changed stock, stale preview, reused idempotency key");
    REFUSALS.put("422", "Understood but not allowed by the stock records or recovery rules");
    REFUSALS.put("429", "Rate limit reached; see Retry-After");
  }

  @Bean
  OpenAPI rewindOpenApi() {
    return new OpenAPI()
        .info(new Info().title("Rewind API").version("v1").description("""
            Inventory records, history, incidents and recovery for one workspace at a time.

            Every workspace route needs an access token for this API (`Authorization: Bearer <token>`), issued to \
            an authorized application and valid for five minutes or less. Membership and the permission of the route are checked on every request.

            Changes to stock need an `Idempotency-Key` header. Errors always have the same shape (`ApiError`).

            Roles: viewer reads; operator also records changes and creates previews; recovery approver reads, \
            previews, approves and reads the audit history; administrator can do all of these and add the starter data."""))
        .servers(List.of(new Server().url("/")))
        .components(new Components().addSecuritySchemes(BEARER,
            new SecurityScheme().type(SecurityScheme.Type.HTTP).scheme("bearer").bearerFormat("JWT")))
        .addSecurityItem(new SecurityRequirement().addList(BEARER));
  }

  @Bean
  OpenApiCustomizer refusals() {
    return api -> {
      var resolved = ModelConverters.getInstance().readAllAsResolvedSchema(ApiError.class);
      resolved.referencedSchemas.forEach((name, schema) -> api.getComponents().addSchemas(name, schema));
      Content body = new Content().addMediaType("application/json", new MediaType().schema(new Schema<>().$ref("#/components/schemas/ApiError")));
      api.getPaths().forEach((path, item) -> item.readOperations().forEach(operation -> {
        if ("/api/v1/status".equals(path)) {
          operation.setSecurity(List.of());
          return;
        }
        REFUSALS.forEach((code, meaning) -> operation.getResponses().addApiResponse(code, new ApiResponse().description(meaning).content(body)));
      }));
    };
  }
}
