package dev.rewind.access;

/**
 * Why access was refused. The reason is for logs and tests only: a caller is always told the same
 * thing, so a refusal never reveals whether an account, organization or membership exists.
 */
public enum AccessDenial {
  UNKNOWN_ACCOUNT,
  ACCOUNT_DISABLED,
  NOT_A_MEMBER,
  MEMBERSHIP_INACTIVE,
  INSUFFICIENT_PERMISSION
}
