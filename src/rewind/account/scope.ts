// Which data a screen may show: the browser-only guest demo, or one signed-in person's chosen
// organization. A scope is the key for anything fetched for an account; data held for one
// scope is never returned for another, so switching organization or person, or signing out,
// can never leave the previous data visible. Guest demo data and account data never mix.

export type WorkspaceScope = { readonly kind: "guest" } | { readonly kind: "account"; readonly userId: string; readonly organizationId: string | null };

export const GUEST_SCOPE: WorkspaceScope = { kind: "guest" };

export function scopeKey(scope: WorkspaceScope): string {
  return scope.kind === "guest" ? "guest" : `account:${scope.userId}:${scope.organizationId ?? "none"}`;
}

export function sameScope(a: WorkspaceScope, b: WorkspaceScope): boolean {
  return scopeKey(a) === scopeKey(b);
}

/** Holds one value tagged with the scope it was loaded for; reading with any other scope yields nothing. */
export class ScopedHolder<T> {
  #key: string | null = null;
  #value: T | undefined;

  set(scope: WorkspaceScope, value: T): void {
    this.#key = scopeKey(scope);
    this.#value = value;
  }

  get(scope: WorkspaceScope): T | undefined {
    return this.#key === scopeKey(scope) ? this.#value : undefined;
  }

  clear(): void {
    this.#key = null;
    this.#value = undefined;
  }
}
