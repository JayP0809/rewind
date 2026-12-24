// The three identity calls to the Rewind server. Every failure is reported as a typed error:
// this module never returns demo data, never retries as a guest and never invents an account.
// It has no access to the browser-local demo session (see account.test.ts, which checks the imports).

export interface MembershipView {
  organizationId: string;
  slug: string;
  displayName: string;
  role: "viewer" | "operator" | "recovery_approver" | "administrator";
  permissions: readonly string[];
}

export interface Me {
  accountExists: boolean;
  userId: string | null;
  memberships: readonly MembershipView[];
}

export type AccountApiError =
  | { kind: "not-configured" }
  | { kind: "signed-out" }
  /** The server could not be reached (offline, starting up, blocked). Nothing was changed. */
  | { kind: "unreachable" }
  /** The server answered 401 or 403: the sign-in was not accepted. */
  | { kind: "rejected"; status: number }
  | { kind: "server"; status: number }
  | { kind: "invalid-response" };

export type ApiResult<T> = { ok: true; value: T } | { ok: false; error: AccountApiError };

export interface ApiDeps {
  baseUrl: string | null;
  /** Returns a fresh session token for the signed-in person, or null when signed out. */
  getToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  /** The hosted server may be waking from sleep, so the wait is long. */
  timeoutMs?: number;
}

const ROLES = new Set(["viewer", "operator", "recovery_approver", "administrator"]);

export function fetchMe(deps: ApiDeps): Promise<ApiResult<Me>> {
  return call(deps, "GET", "/api/v1/me");
}

export function createAccount(deps: ApiDeps): Promise<ApiResult<Me>> {
  return call(deps, "POST", "/api/v1/me/account");
}

async function call(deps: ApiDeps, method: "GET" | "POST", path: string): Promise<ApiResult<Me>> {
  if (!deps.baseUrl) return { ok: false, error: { kind: "not-configured" } };
  let token: string | null;
  try {
    token = await deps.getToken();
  } catch {
    return { ok: false, error: { kind: "signed-out" } };
  }
  if (!token) return { ok: false, error: { kind: "signed-out" } };
  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(deps.baseUrl + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(deps.timeoutMs ?? 30_000),
    });
  } catch {
    return { ok: false, error: { kind: "unreachable" } };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, error: { kind: "rejected", status: response.status } };
  if (!response.ok) return { ok: false, error: { kind: "server", status: response.status } };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, error: { kind: "invalid-response" } };
  }
  const me = parseMe(body);
  return me ? { ok: true, value: me } : { ok: false, error: { kind: "invalid-response" } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Strict validation of the server's answer: anything unexpected is an invalid response, never partially trusted. */
export function parseMe(value: unknown): Me | null {
  if (!isObject(value) || typeof value.accountExists !== "boolean" || !Array.isArray(value.memberships)) return null;
  if (value.userId !== null && !(typeof value.userId === "string" && UUID.test(value.userId))) return null;
  if (value.accountExists !== (value.userId !== null)) return null;
  const memberships: MembershipView[] = [];
  for (const m of value.memberships) {
    if (!isObject(m)) return null;
    if (typeof m.organizationId !== "string" || !UUID.test(m.organizationId)) return null;
    if (typeof m.slug !== "string" || typeof m.displayName !== "string") return null;
    if (typeof m.role !== "string" || !ROLES.has(m.role)) return null;
    if (!Array.isArray(m.permissions) || !m.permissions.every((p) => typeof p === "string")) return null;
    memberships.push({ organizationId: m.organizationId, slug: m.slug, displayName: m.displayName, role: m.role as MembershipView["role"], permissions: m.permissions as string[] });
  }
  if (!value.accountExists && memberships.length > 0) return null;
  return { accountExists: value.accountExists, userId: value.userId as string | null, memberships };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
