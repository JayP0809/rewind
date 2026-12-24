package dev.rewind.recovery;

/** One server-side eligibility check. NOT_EVALUATED never counts as passing. */
public record RecoveryCheck(Code code, Outcome outcome, String detail) {

  public enum Code {
    /** Incident, original and flagged event concern the same facility, zone and SKU. */
    SAME_POSITION,
    /** Same movement type, document, quantity; original recorded first and occurred no later. */
    DUPLICATE_SHAPE,
    /** The duplicate detector independently pairs these two events. */
    DETECTOR_CONFIRMS,
    /** An opening balance is recorded, so before and after are known. */
    OPENING_KNOWN,
    /** No compensation of the flagged event exists. */
    NOT_COMPENSATED,
    /** The derived compensation id is valid and unused in the organization. */
    COMPENSATION_ID_AVAILABLE,
    /** The corrected balance is not negative. */
    RESULT_NOT_NEGATIVE,
    /** SKU-level physical evidence: passed corroborates, failed contradicts, not evaluated is missing. */
    PHYSICAL_EVIDENCE
  }

  public enum Outcome { PASSED, FAILED, NOT_EVALUATED }

  static RecoveryCheck of(Code code, boolean passed, String detail) {
    return new RecoveryCheck(code, passed ? Outcome.PASSED : Outcome.FAILED, detail);
  }

  public boolean passed() {
    return outcome == Outcome.PASSED;
  }
}
