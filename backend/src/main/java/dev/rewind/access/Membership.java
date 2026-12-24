package dev.rewind.access;

import java.util.UUID;

/** One membership of a user, as listed to that user. */
public record Membership(UUID organizationId, String slug, String displayName, Role role, MembershipStatus status) {}
