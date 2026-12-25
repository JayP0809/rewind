import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AFTER_SIGN_OUT_PATH, readAccountConfig } from "./config.ts";
import { fetchSignedIn, parseSignedIn, safeReturnTo } from "./identity.ts";
import { GUEST_SCOPE, ScopedHolder, sameScope, scopeKey, type WorkspaceScope } from "./scope.ts";
import { createAccount, fetchMe, parseMe, type Me } from "./api.ts";
import { INITIAL_ACCOUNT, accountReducer, scopeOf, type AccountState } from "./state.ts";
import { accountMessage, roleName } from "../plain/account.ts";

const U1 = "11111111-1111-4111-8111-111111111111";
const O1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const O2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const me = (orgs: string[] = [O1]): Me => ({
  accountExists: true,
  userId: U1,
  memberships: orgs.map((organizationId) => ({ organizationId, slug: `org-${organizationId[0]}`, displayName: "Personal workspace", role: "administrator", permissions: ["inventory_view"] })),
});

// ---- configuration ----

test("the browser learns only whether sign-in exists", () => {
  assert.equal(readAccountConfig("on").signInAvailable, true);
  for (const flag of [undefined, "", "off", "true"]) assert.equal(readAccountConfig(flag).signInAvailable, false, String(flag));
});

// ---- scope isolation ----

test("data held for one scope is never returned for another", () => {
  const a: WorkspaceScope = { kind: "account", userId: "u1", organizationId: "o1" };
  const b: WorkspaceScope = { kind: "account", userId: "u2", organizationId: "o1" };
  const c: WorkspaceScope = { kind: "account", userId: "u1", organizationId: "o2" };
  const holder = new ScopedHolder<string>();
  holder.set(a, "private data");
  assert.equal(holder.get(a), "private data");
  for (const other of [b, c, GUEST_SCOPE]) assert.equal(holder.get(other), undefined);
  holder.clear();
  assert.equal(holder.get(a), undefined);
  assert.equal(scopeKey(GUEST_SCOPE), "guest");
  assert.equal(sameScope(a, { ...a }), true);
  assert.equal(sameScope(a, b), false);
});

// ---- the account state machine ----

test("a guest stays a guest until someone signs in, and signing out returns to the guest demo", () => {
  assert.equal(INITIAL_ACCOUNT.status, "guest");
  assert.deepEqual(scopeOf(INITIAL_ACCOUNT), GUEST_SCOPE);
  let s = accountReducer(INITIAL_ACCOUNT, { type: "signed-in", person: "person_a" });
  assert.equal(s.status, "checking");
  assert.deepEqual(scopeOf(s), GUEST_SCOPE, "no account data before the server answers");
  s = accountReducer(s, { type: "loaded", person: "person_a", me: me() });
  assert.equal(s.status, "ready");
  assert.deepEqual(scopeOf(s), { kind: "account", userId: U1, organizationId: O1 });
  s = accountReducer(s, { type: "signed-out" });
  assert.deepEqual(s, INITIAL_ACCOUNT);
  assert.deepEqual(scopeOf(s), GUEST_SCOPE, "nothing from the account remains");
});

test("an answer for a previous person or after sign-out is discarded", () => {
  let s: AccountState = accountReducer(INITIAL_ACCOUNT, { type: "signed-in", person: "person_a" });
  s = accountReducer(s, { type: "signed-in", person: "person_b" }); // a different person on the same device
  assert.deepEqual(s, { status: "checking", person: "person_b" });
  assert.deepEqual(accountReducer(s, { type: "loaded", person: "person_a", me: me() }), s, "late answer for the previous person");
  assert.deepEqual(accountReducer(s, { type: "failed", person: "person_a", error: { kind: "unreachable" } }), s);
  const out = accountReducer(s, { type: "signed-out" });
  assert.deepEqual(accountReducer(out, { type: "loaded", person: "person_b", me: me() }), out, "late answer after sign-out");
});

test("signing in again as the same person keeps what is known, and only listed organizations can be selected", () => {
  let s: AccountState = accountReducer(INITIAL_ACCOUNT, { type: "signed-in", person: "person_a" });
  s = accountReducer(s, { type: "loaded", person: "person_a", me: me([O1, O2]) });
  s = accountReducer(s, { type: "select-organization", organizationId: O2 });
  assert.equal(s.status === "ready" && s.selectedOrganizationId, O2);
  assert.equal(accountReducer(s, { type: "signed-in", person: "person_a" }), s);
  assert.equal(accountReducer(s, { type: "select-organization", organizationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }), s, "an organization the server did not list");
  // A refresh keeps the selection while that organization is still listed, and drops it otherwise.
  const kept = accountReducer(s, { type: "loaded", person: "person_a", me: me([O1, O2]) });
  assert.equal(kept.status === "ready" && kept.selectedOrganizationId, O2);
  const dropped = accountReducer(s, { type: "loaded", person: "person_a", me: me([O1]) });
  assert.equal(dropped.status === "ready" && dropped.selectedOrganizationId, O1);
});

test("a failure keeps the person signed in but never produces account data", () => {
  let s: AccountState = accountReducer(INITIAL_ACCOUNT, { type: "signed-in", person: "person_a" });
  s = accountReducer(s, { type: "failed", person: "person_a", error: { kind: "unreachable" } });
  assert.equal(s.status, "failed");
  assert.deepEqual(scopeOf(s), GUEST_SCOPE);
  assert.equal(accountReducer(INITIAL_ACCOUNT, { type: "failed", person: "x", error: { kind: "unreachable" } }), INITIAL_ACCOUNT);
});

// ---- the server calls ----

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("a signed-in request names its person and carries no token", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const result = await fetchMe({
    baseUrl: "https://rewind.example",
    person: () => "person-a",
    fetchImpl: (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return json(me());
    }) as unknown as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(seen!.url, "https://rewind.example/api/v1/me");
  assert.equal((seen!.init.headers as Record<string, string>)["X-Rewind-Person"], "person-a");
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, undefined);
  assert.equal(seen!.init.credentials, "same-origin");
  assert.equal(seen!.init.method, "GET");
});

test("creating an account is a POST with no body and no client-chosen role or organization", async () => {
  let init: RequestInit | null = null;
  await createAccount({
    baseUrl: "https://rewind.example",
    person: () => "person-a",
    fetchImpl: (async (_u: string, i: RequestInit) => {
      init = i;
      return json(me(), 201);
    }) as unknown as typeof fetch,
  });
  assert.equal(init!.method, "POST");
  assert.equal(init!.body, undefined);
});

test("every failure is a typed error and none falls back to demo data", async () => {
  const deps = (fetchImpl: typeof fetch, person: string | null = "person-a") => ({ baseUrl: "https://a.example", person: () => person, fetchImpl });
  const answer = (body: unknown, status = 200) => fetchMe(deps((async () => json(body, status)) as unknown as typeof fetch));
  const failing = (e: unknown) => fetchMe(deps((async () => { throw e; }) as unknown as typeof fetch));
  assert.deepEqual(await failing(new TypeError("fetch failed")), { ok: false, error: { kind: "unreachable" } });
  assert.deepEqual(await answer({}, 502), { ok: false, error: { kind: "unreachable" } });
  assert.deepEqual(await answer({}, 504), { ok: false, error: { kind: "unreachable" } });
  assert.deepEqual(await answer({}, 401), { ok: false, error: { kind: "rejected", status: 401 } });
  assert.deepEqual(await answer({}, 403), { ok: false, error: { kind: "rejected", status: 403 } });
  assert.deepEqual(await answer({}, 503), { ok: false, error: { kind: "server", status: 503 } });
  assert.deepEqual(await fetchMe(deps((async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch)), { ok: false, error: { kind: "invalid-response" } });
  assert.deepEqual(await answer({ accountExists: "yes" }), { ok: false, error: { kind: "invalid-response" } });
  assert.deepEqual(await fetchMe(deps((async () => json(me())) as unknown as typeof fetch, null)), { ok: false, error: { kind: "signed-out" } });
});

test("no request is made when signed out", async () => {
  let calls = 0;
  const fetchImpl = (async () => { calls += 1; return json(me()); }) as unknown as typeof fetch;
  await fetchMe({ baseUrl: "https://a.example", person: () => null, fetchImpl });
  assert.equal(calls, 0);
});

test("who is signed in is read strictly, and not knowing is not the same as signed out", async () => {
  assert.deepEqual(parseSignedIn({ signedIn: false }), { signedIn: false });
  assert.deepEqual(parseSignedIn({ signedIn: true, person: "p", name: "A", email: 1 }), { signedIn: true, person: "p", name: "A", email: null, picture: null });
  for (const bad of [null, [], "x", {}, { signedIn: true }, { signedIn: true, person: "" }, { signedIn: "no" }]) assert.equal(parseSignedIn(bad), null, JSON.stringify(bad));
  assert.equal(await fetchSignedIn((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch), null);
  assert.equal(await fetchSignedIn((async () => json({}, 500)) as unknown as typeof fetch), null);
});

test("a sign-in may only come back to the application's own pages", () => {
  for (const path of ["/app", "/app/workspace", "/app/workspace/history", "/app/time-machine"]) assert.equal(safeReturnTo(path), path);
  for (const path of [null, "", "/", "/playground", "//evil.example", "https://evil.example", "/app/../x", "/app?x=1", "/app\\evil", "/appx"]) {
    assert.equal(safeReturnTo(path), "/app", String(path));
  }
});

test("the server's answer is validated strictly", () => {
  assert.ok(parseMe({ accountExists: false, userId: null, memberships: [] }));
  assert.ok(parseMe(me()));
  for (const bad of [
    null, [], "x", {},
    { accountExists: true, userId: null, memberships: [] },
    { accountExists: false, userId: U1, memberships: [] },
    { accountExists: false, userId: null, memberships: [me().memberships[0]] },
    { accountExists: true, userId: "not-a-uuid", memberships: [] },
    { accountExists: true, userId: U1, memberships: [{ ...me().memberships[0], role: "root" }] },
    { accountExists: true, userId: U1, memberships: [{ ...me().memberships[0], organizationId: "acme" }] },
    { accountExists: true, userId: U1, memberships: [{ ...me().memberships[0], permissions: [1] }] },
  ]) assert.equal(parseMe(bad), null, JSON.stringify(bad));
});

// ---- the guest demo stays independent ----

test("the account layer cannot reach the guest session or the demo data", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const source = readFileSync(join(dir, file), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
    for (const spec of imports) assert.ok(!/session|simulation|model|ledger|fixtures/.test(spec), `${file} imports ${spec}`);
    assert.ok(!/localStorage|sessionStorage/.test(source), `${file} touches browser storage`);
  }
});

// ---- plain wording ----

test("account wording is plain, honest about fictional data, and free of dashes and jargon", () => {
  const states: AccountState[] = [
    INITIAL_ACCOUNT,
    { status: "checking", person: "a" },
    { status: "failed", person: "a", error: { kind: "unreachable" } },
    { status: "failed", person: "a", error: { kind: "rejected", status: 401 } },
    { status: "failed", person: "a", error: { kind: "server", status: 500 } },
    { status: "failed", person: "a", error: { kind: "signed-out" } },
    { status: "ready", person: "a", me: me(), selectedOrganizationId: O1 },
    { status: "ready", person: "a", me: { accountExists: false, userId: null, memberships: [] }, selectedOrganizationId: null },
  ];
  for (const config of [{ signInAvailable: true }, { signInAvailable: false }]) {
    for (const s of states) {
      const m = accountMessage(s, config);
      assert.ok(m.headline.length > 0 && m.detail.length > 0);
      assert.ok(!/[–—]/.test(m.headline + m.detail), "no dashes");
      assert.ok(!/\b(JWT|token|issuer|membership|Clerk|Auth0|OAuth|cookie|401|403)\b/i.test(m.headline + m.detail), `jargon in: ${m.headline} ${m.detail}`);
    }
  }
  assert.match(accountMessage(INITIAL_ACCOUNT, { signInAvailable: true }).detail, /fictional/);
  assert.match(accountMessage({ status: "failed", person: "a", error: { kind: "unreachable" } }, { signInAvailable: true }).detail, /Nothing was saved or changed/);
  assert.equal(roleName("recovery_approver"), "Recovery approver");
  assert.equal(roleName("unknown"), "Member");
});

test("signing out returns to the guest demo, never the site root", () => {
  assert.equal(AFTER_SIGN_OUT_PATH, "/app");
});

test("the account panel shows the person and their workspace, never internal details", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, "../../app-shell/account/AccountPanel.tsx"), "utf8");
  assert.doesNotMatch(source, /technical details|<details|<summary/i);
  assert.doesNotMatch(source, /\.userId|\.permissions|\.slug|apiBaseUrl/);
  assert.doesNotMatch(source, /\{[^{}]*\.organizationId\}(?!>)(?<!key=\{m\.organizationId\})/);
  for (const kept of ["displayName", "email", "imageUrl", "roleName(", "Sign out"]) assert.ok(source.includes(kept), kept);
});
