// What the frontend does when access changes under it: it must notice, clear what it loaded and
// never mistake a network blip for a refusal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { INITIAL_ACCOUNT, accountReducer, recheckAction, scopeOf, type AccountState } from "../account/state.ts";
import { spaced } from "../account/throttle.ts";
import { accountMessage } from "../plain/account.ts";
import { createClient } from "./client.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const me = { accountExists: true, userId: "22222222-2222-4222-8222-222222222222", memberships: [{ organizationId: ORG, slug: "s", displayName: "Mine", role: "administrator" as const, permissions: ["inventory_view"] }] };

function client(status: number, code: string | null, token: string | null = "token") {
  let refusals = 0;
  const api = createClient({
    baseUrl: "http://localhost:8080",
    organizationId: ORG,
    getToken: async () => token,
    onAccessRefused: () => refusals++,
    fetchImpl: (async () => new Response(JSON.stringify({ status, code, message: "x", path: "/", timestamp: "2026-12-14T00:00:00Z", fieldErrors: [], details: {} }), { status })) as typeof fetch,
  });
  return { api, refusals: () => refusals };
}

test("a refused session or refused access is reported once per request", async () => {
  for (const [status, code] of [[401, "INVALID_TOKEN"], [403, "ACCESS_DENIED"]] as const) {
    const { api, refusals } = client(status, code);
    await api.inventory({});
    assert.equal(refusals(), 1, `${status} ${code}`);
  }
  const signedOut = client(200, null, null);
  await signedOut.api.inventory({});
  assert.equal(signedOut.refusals(), 1);
});

test("an ordinary refusal or failure does not re-check the account", async () => {
  for (const [status, code] of [[404, "NOT_FOUND"], [409, "VERSION_CONFLICT"], [429, "RATE_LIMITED"], [500, "INTERNAL_ERROR"], [503, "TEMPORARILY_UNAVAILABLE"]] as const) {
    const { api, refusals } = client(status, code);
    await api.inventory({});
    assert.equal(refusals(), 0, `${status} ${code}`);
  }
});

const ready: AccountState = { status: "ready", person: "user_a", me, selectedOrganizationId: ORG };

test("a disabled account found on re-check drops back to no data", () => {
  const action = recheckAction("user_a", { ok: false, error: { kind: "rejected", status: 403 } });
  const next = accountReducer(ready, action!);
  assert.equal(next.status, "failed");
  assert.equal(scopeOf(next).kind, "guest");
  assert.equal(accountMessage(next, { signInAvailable: true }).headline, "This account has no access");
});

test("a suspended membership found on re-check leaves no workspace selected", () => {
  const next = accountReducer(ready, recheckAction("user_a", { ok: true, value: { ...me, memberships: [] } })!);
  assert.equal(next.status === "ready" && next.selectedOrganizationId, null);
});

test("an unreachable or confused server changes nothing", () => {
  for (const error of [{ kind: "unreachable" }, { kind: "server", status: 503 }, { kind: "invalid-response" }] as const) {
    assert.equal(recheckAction("user_a", { ok: false, error }), null);
  }
});

test("a late answer about someone who has left is discarded", () => {
  const action = recheckAction("user_a", { ok: true, value: me })!;
  assert.equal(accountReducer(INITIAL_ACCOUNT, action), INITIAL_ACCOUNT);
  const other: AccountState = { status: "checking", person: "user_b" };
  assert.equal(accountReducer(other, action), other);
});

test("a re-check asked for too soon is delayed, never dropped", () => {
  let time = 0;
  let runs = 0;
  let due: { run: () => void; at: number } | null = null;
  const check = spaced(() => runs++, 3_000, { now: () => time, later: (run, ms) => (due = { run, at: time + ms }) });
  const advance = (to: number) => {
    time = to;
    if (due && due.at <= time) {
      const { run } = due;
      due = null;
      run();
    }
  };
  check();
  advance(0);
  assert.equal(runs, 1, "the first runs at once");
  advance(500);
  check();
  check();
  check();
  advance(2_999);
  assert.equal(runs, 1);
  advance(3_000);
  assert.equal(runs, 2, "several requests become one, after the gap");
  advance(20_000);
  check();
  advance(20_000);
  assert.equal(runs, 3);
});
