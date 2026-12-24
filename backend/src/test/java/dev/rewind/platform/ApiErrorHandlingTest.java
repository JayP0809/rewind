package dev.rewind.platform;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.rewind.platform.api.ApiExceptionHandler;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The shared error format, exercised through a controller that exists only in
 * this test (no such endpoint ships). Security filters are off here; they are
 * tested in SafeConfigurationTest.
 */
@WebMvcTest(controllers = ApiErrorHandlingTest.ProbeController.class)
@AutoConfigureMockMvc(addFilters = false)
@Import({ApiExceptionHandler.class, ApiErrorHandlingTest.ProbeController.class})
class ApiErrorHandlingTest {

  @Autowired MockMvc mvc;

  @Test
  void invalidBodyListsEveryInvalidFieldInOrder() throws Exception {
    mvc.perform(post("/probe/items").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":\"\",\"quantity\":0}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
        .andExpect(jsonPath("$.path").value("/probe/items"))
        .andExpect(jsonPath("$.timestamp").exists())
        .andExpect(jsonPath("$.fieldErrors.length()").value(2))
        .andExpect(jsonPath("$.fieldErrors[0].field").value("quantity"))
        .andExpect(jsonPath("$.fieldErrors[1].field").value("sku"));
  }

  @Test
  void invalidPathAndQueryParametersAreValidationErrors() throws Exception {
    mvc.perform(get("/probe/items/not-an-id"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
        .andExpect(jsonPath("$.fieldErrors[0].field").value("id"));
    mvc.perform(get("/probe/page").param("size", "abc")).andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
  }

  @Test
  void malformedJsonIsReportedWithoutParserDetails() throws Exception {
    mvc.perform(post("/probe/items").contentType(MediaType.APPLICATION_JSON).content("{\"sku\":"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"))
        .andExpect(jsonPath("$.message").value("The request could not be read. Check its format and parameters."));
  }

  @Test
  void wrongMethodAndContentTypeHaveTheirOwnCodes() throws Exception {
    mvc.perform(put("/probe/items")).andExpect(status().isMethodNotAllowed()).andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    mvc.perform(post("/probe/items").contentType(MediaType.TEXT_PLAIN).content("x")).andExpect(status().isUnsupportedMediaType()).andExpect(jsonPath("$.code").value("UNSUPPORTED_MEDIA_TYPE"));
  }

  @Test
  void unexpectedErrorsNeverLeakTheirMessage() throws Exception {
    mvc.perform(get("/probe/boom"))
        .andExpect(status().isInternalServerError())
        .andExpect(jsonPath("$.code").value("INTERNAL_ERROR"))
        .andExpect(jsonPath("$.message").value("Something went wrong on the server. Nothing was changed by this request."));
  }

  @Test
  void operationRejectionsRevealOnlyTheirPublicCode() throws Exception {
    mvc.perform(get("/probe/stale"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("STALE_PREVIEW"))
        .andExpect(jsonPath("$.message").value("The preview is out of date. Nothing was changed; create a new preview and review it."))
        .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("position version"))));
    mvc.perform(get("/probe/foreign"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.code").value("NOT_FOUND"))
        .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("another organization"))));
    mvc.perform(get("/probe/busy"))
        .andExpect(status().isServiceUnavailable())
        .andExpect(header().string("Retry-After", "1"))
        .andExpect(jsonPath("$.code").value("TEMPORARILY_UNAVAILABLE"));
  }

  @Test
  void anOverloadedDatabaseIsBusyNotBroken() throws Exception {
    mvc.perform(get("/probe/no-connection"))
        .andExpect(status().isServiceUnavailable())
        .andExpect(header().string("Retry-After", "2"))
        .andExpect(jsonPath("$.code").value("TEMPORARILY_UNAVAILABLE"))
        .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("pool"))));
  }

  record NewItem(@NotBlank String sku, @Positive int quantity) {}

  @RestController
  static class ProbeController {
    @PostMapping("/probe/items")
    String create(@Valid @RequestBody NewItem item) {
      return "ok";
    }

    @GetMapping("/probe/items/{id}")
    String find(@PathVariable @Pattern(regexp = "^TX-\\d+$") String id) {
      return id;
    }

    @GetMapping("/probe/page")
    String page(@RequestParam int size) {
      return String.valueOf(size);
    }

    @GetMapping("/probe/stale")
    String stale() {
      throw new dev.rewind.operation.OperationRejectedException(dev.rewind.operation.RejectionReason.STALE_PREVIEW, "position version 41 is not 40");
    }

    @GetMapping("/probe/foreign")
    String foreign() {
      throw new dev.rewind.operation.OperationRejectedException(dev.rewind.operation.RejectionReason.CROSS_ORGANIZATION, "The preview belongs to another organization");
    }

    @GetMapping("/probe/busy")
    String busy() {
      throw new dev.rewind.operation.OperationRejectedException(dev.rewind.operation.RejectionReason.DATABASE_CONTENTION, "lock timeout on event_stream");
    }

    @GetMapping("/probe/no-connection")
    String noConnection() {
      throw new org.springframework.jdbc.CannotGetJdbcConnectionException("connection pool exhausted");
    }

    @GetMapping("/probe/boom")
    String boom() {
      throw new IllegalStateException("secret internal detail: jdbc:postgresql://db/rewind");
    }
  }
}
