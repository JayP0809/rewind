package dev.rewind.platform.limits;

import dev.rewind.platform.api.ApiError;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.http.MediaType;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.ObjectMapper;

/** Refuses oversized request bodies, whether or not their length is announced. */
class RequestSizeLimitFilter extends OncePerRequestFilter {

  private final int limit;
  private final ObjectMapper json;

  RequestSizeLimitFilter(LimitProperties limits, ObjectMapper json) {
    this.limit = limits.maxRequestBytes();
    this.json = json;
  }

  @Override
  protected boolean shouldNotFilter(HttpServletRequest request) {
    return !request.getRequestURI().startsWith("/api/");
  }

  @Override
  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws ServletException, IOException {
    if (request.getContentLengthLong() > limit) {
      response.setStatus(413);
      response.setContentType(MediaType.APPLICATION_JSON_VALUE);
      json.writeValue(response.getOutputStream(), ApiError.of(413, "REQUEST_TOO_LARGE", "The request is too large.", request.getRequestURI()));
      return;
    }
    chain.doFilter(new Bounded(request, limit), response);
  }

  /** Stops reading a body of unknown length once it passes the limit. */
  private static final class Bounded extends HttpServletRequestWrapper {
    private final int limit;

    Bounded(HttpServletRequest request, int limit) {
      super(request);
      this.limit = limit;
    }

    @Override
    public ServletInputStream getInputStream() throws IOException {
      ServletInputStream in = super.getInputStream();
      return new ServletInputStream() {
        private long read;

        private int counted(int n) throws IOException {
          if (n > 0 && (read += n) > limit) throw new IOException("Request body is larger than " + limit + " bytes");
          return n;
        }

        @Override
        public int read() throws IOException {
          int b = in.read();
          if (b >= 0) counted(1);
          return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
          return counted(in.read(b, off, len));
        }

        @Override
        public boolean isFinished() {
          return in.isFinished();
        }

        @Override
        public boolean isReady() {
          return in.isReady();
        }

        @Override
        public void setReadListener(ReadListener listener) {
          in.setReadListener(listener);
        }
      };
    }
  }
}
