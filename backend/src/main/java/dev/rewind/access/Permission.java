package dev.rewind.access;

/**
 * A single thing a person may be allowed to do inside one organization. Code checks permissions,
 * never role names, so a role can change what it grants in one place ({@link Role}) without
 * touching any operation.
 */
public enum Permission {
  /** Read inventory, transaction history, reconstructed states and incidents. */
  INVENTORY_VIEW,
  /** Record inventory movements and counts. */
  INVENTORY_OPERATE,
  /** Ask for a recovery preview (this stores a server-side preview record). */
  RECOVERY_PREVIEW,
  /** Approve a reviewed recovery, which writes a corrective transaction. */
  RECOVERY_APPROVE,
  /** Read the organization's audit records, security alerts and exports. */
  AUDIT_VIEW,
  /** Close security alerts. Kept from approvers, so nobody dismisses an alert about their own approvals by role alone. */
  SECURITY_MANAGE,
  /** Add members and change their role or status. */
  MEMBERS_MANAGE,
  /** Load the fictional starter data into one's own personal workspace. */
  WORKSPACE_SETUP
}
