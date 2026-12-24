package dev.rewind.access;

import java.util.UUID;

/** An application user as the server knows it. */
public record UserAccount(UUID id, boolean active) {}
