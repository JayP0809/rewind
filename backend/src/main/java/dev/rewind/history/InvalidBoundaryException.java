package dev.rewind.history;

/** The boundary names nothing in this organization's history (or lies beyond its end). */
public class InvalidBoundaryException extends RuntimeException {
  public InvalidBoundaryException(String message) {
    super(message);
  }
}
