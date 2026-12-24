package dev.rewind.access;

import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The identity endpoints. They exist to let a signed-in person see their own
 * account and access, and to verify the authorization chain. They accept no body and no actor,
 * organization or role from the client: identity comes only from the verified token, and an
 * organization id in the path is a request to check access, never a grant of it. Registered only
 * when sign-in is enabled; otherwise the paths do not exist and the default-deny rule answers.
 */
@Tag(name = "Account", description = "Who you are and which workspaces you can use.")
@RestController
@RequestMapping("/api/v1")
@ConditionalOnProperty(name = "rewind.auth.enabled", havingValue = "true")
@dev.rewind.platform.config.RequiresDatabase
class MeController {

  private final AccountService accounts;

  MeController(AccountService accounts) {
    this.accounts = accounts;
  }

  /** The caller's own account, if one exists. Never creates anything. */
  @GetMapping("/me")
  MeResponse me(@AuthenticationPrincipal Jwt token) {
    return describe(accounts.find(AuthenticatedIdentity.from(token)).orElse(null));
  }

  /** Creates the caller's account and personal workspace on first use; the same call afterwards changes nothing. */
  @PostMapping("/me/account")
  ResponseEntity<MeResponse> createAccount(@AuthenticationPrincipal Jwt token) {
    AccountService.Provisioned result = accounts.provision(AuthenticatedIdentity.from(token));
    return ResponseEntity.status(result.created() ? HttpStatus.CREATED : HttpStatus.OK).body(describe(result.account()));
  }

  /** What the caller may do in one organization; refused identically whether it is missing or not theirs. */
  @GetMapping("/organizations/{organizationId}/access")
  @RequiresPermission(Permission.INVENTORY_VIEW)
  AccessResponse organizationAccess(OrganizationAccess a) {
    return new AccessResponse(a.organization().organizationId(), a.organization().slug(), a.role().dbValue(), permissionNames(a.permissions()));
  }

  /** A disabled account learns nothing and changes nothing: not even which workspaces it had. */
  private MeResponse describe(UserAccount account) {
    if (account == null) return new MeResponse(false, null, List.of());
    if (!account.active()) throw new AccessDeniedException(AccessDenial.ACCOUNT_DISABLED);
    List<MembershipView> memberships = accounts.membershipsOf(account.id()).stream()
        .map(m -> new MembershipView(m.organizationId(), m.slug(), m.displayName(), m.role().dbValue(), permissionNames(m.role().permissions())))
        .toList();
    return new MeResponse(true, account.id(), memberships);
  }

  private static List<String> permissionNames(Set<Permission> permissions) {
    return permissions.stream().map(p -> p.name().toLowerCase(java.util.Locale.ROOT)).sorted().toList();
  }

  record MeResponse(boolean accountExists, UUID userId, List<MembershipView> memberships) {}

  record MembershipView(UUID organizationId, String slug, String displayName, String role, List<String> permissions) {}

  record AccessResponse(UUID organizationId, String slug, String role, List<String> permissions) {}
}
