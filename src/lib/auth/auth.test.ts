import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readServerAuthConfig } from "./config.ts";
import { MAX_BODY_BYTES, allowedPath, forwardToServer, signInRouteUrl, type ForwardDeps } from "./forward.ts";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SITE = "https://rewind.example";
const SERVER = "https://api.rewind.example";

const SETTINGS = {
  AUTH0_DOMAIN: "example.us.auth0.com",
  AUTH0_CLIENT_ID: "abcdefgh12345678abcdefgh12345678",
  AUTH0_CLIENT_SECRET: "s".repeat(64),
  AUTH0_SECRET: "a".repeat(64),
  APP_BASE_URL: SITE,
  AUTH0_AUDIENCE: "https://rewind.example/api",
  REWIND_API_URL: SERVER,
};

test("sign-in needs every setting; none set means a plain guest copy", () => {
  assert.deepEqual(readServerAuthConfig({}), { config: null, problems: [] });
  assert.equal(readServerAuthConfig(SETTINGS).config?.apiUrl, SERVER);
  assert.equal(readServerAuthConfig({ ...SETTINGS, APP_BASE_URL: "http://localhost:3001/" }).config?.appBaseUrl, "http://localhost:3001");
  for (const name of Object.keys(SETTINGS)) {
    const partial = readServerAuthConfig({ ...SETTINGS, [name]: "" });
    assert.deepEqual(partial, { config: null, problems: [name] });
  }
});

test("unsafe settings are refused, and a problem never repeats a value", () => {
  const bad: [keyof typeof SETTINGS, string][] = [
    ["AUTH0_DOMAIN", "https://example.us.auth0.com"],
    ["AUTH0_SECRET", "short"],
    ["APP_BASE_URL", "http://rewind.example"],
    ["REWIND_API_URL", "http://api.rewind.example"],
    ["REWIND_API_URL", "https://user:pw@api.rewind.example"],
    ["REWIND_API_URL", "https://api.rewind.example/path"],
    ["AUTH0_AUDIENCE", "rewind"],
  ];
  for (const [name, value] of bad) assert.deepEqual(readServerAuthConfig({ ...SETTINGS, [name]: value }), { config: null, problems: [name] }, value);
});

interface Sent {
  url: string;
  init: RequestInit;
}
function forwarding(extra: Partial<ForwardDeps> = {}, answer: () => Response = () => Response.json({ ok: true })) {
  const sent: Sent[] = [];
  const deps: ForwardDeps = {
    apiUrl: SERVER,
    appBaseUrl: SITE,
    currentPerson: async () => "person-a",
    accessToken: async () => ({ ok: true, token: "access-token" }),
    fetchImpl: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return answer();
    }) as unknown as typeof fetch,
    ...extra,
  };
  return { sent, run: (request: Request) => forwardToServer(request, deps) };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(SITE + path, { headers: { "X-Rewind-Person": "person-a", ...headers } });
const post = (path: string, body: string | undefined, headers: Record<string, string> = {}) =>
  new Request(SITE + path, {
    method: "POST",
    body,
    headers: { "X-Rewind-Person": "person-a", Origin: SITE, "Content-Type": "application/json", ...headers },
  });
const code = async (response: Response) => [response.status, ((await response.json()) as { code: string }).code];

test("a request goes on with the token added and nothing of the browser's own", async () => {
  const { sent, run } = forwarding();
  const response = await run(get(`/api/v1/organizations/${ORG}/transactions?page=1`, { Cookie: "session=secret", "X-Other": "x", Authorization: "Bearer forged" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(sent[0]!.url, `${SERVER}/api/v1/organizations/${ORG}/transactions?page=1`);
  assert.deepEqual([...new Headers(sent[0]!.init.headers).keys()].sort(), ["accept", "authorization"]);
  assert.equal(new Headers(sent[0]!.init.headers).get("Authorization"), "Bearer access-token");
});

test("a write keeps its body and idempotency key, and the server's cookies never come back", async () => {
  const { sent, run } = forwarding({}, () => new Response("{}", { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "7", "Set-Cookie": "x=1" } }));
  const response = await run(post(`/api/v1/organizations/${ORG}/movements`, '{"quantity":1}', { "Idempotency-Key": "web-key-000001" }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "7");
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(new Headers(sent[0]!.init.headers).get("Idempotency-Key"), "web-key-000001");
  assert.equal(new TextDecoder().decode(sent[0]!.init.body as ArrayBuffer), '{"quantity":1}');
});

test("another site cannot make a request", async () => {
  const { sent, run } = forwarding();
  const path = `/api/v1/organizations/${ORG}/movements`;
  assert.deepEqual(await code(await run(post(path, "{}", { Origin: "https://evil.example" }))), [403, "REQUEST_REFUSED"]);
  assert.deepEqual(await code(await run(new Request(SITE + path, { method: "POST", headers: { "X-Rewind-Person": "person-a" } }))), [403, "REQUEST_REFUSED"]);
  for (const site of ["cross-site", "same-site", "none"]) assert.deepEqual(await code(await run(get("/api/v1/me", { "Sec-Fetch-Site": site }))), [403, "REQUEST_REFUSED"], site);
  assert.equal(sent.length, 0);
});

test("nothing is sent without a session, or for a person who is no longer signed in", async () => {
  const none = forwarding({ currentPerson: async () => null });
  assert.deepEqual(await code(await none.run(get("/api/v1/me"))), [401, "AUTHENTICATION_REQUIRED"]);
  const other = forwarding({ currentPerson: async () => "person-b" });
  assert.deepEqual(await code(await other.run(get("/api/v1/me"))), [401, "SESSION_CHANGED"]);
  assert.deepEqual(await code(await forwarding().run(new Request(`${SITE}/api/v1/me`))), [401, "SESSION_CHANGED"]);
  const ended = forwarding({ accessToken: async () => ({ ok: false, reason: "signed-out" }) });
  assert.deepEqual(await code(await ended.run(get("/api/v1/me"))), [401, "AUTHENTICATION_REQUIRED"]);
  const down = forwarding({ accessToken: async () => ({ ok: false, reason: "unavailable" }) });
  assert.deepEqual(await code(await down.run(get("/api/v1/me"))), [502, "SERVER_UNREACHABLE"]);
  assert.equal(none.sent.length + other.sent.length + ended.sent.length + down.sent.length, 0);
});

test("only the account and workspace addresses are passed on", async () => {
  for (const path of ["/api/v1/me", "/api/v1/me/account", `/api/v1/organizations/${ORG}/inventory`, `/api/v1/organizations/${ORG}/incidents/INC-4471/recovery-previews`]) {
    assert.ok(allowedPath(path), path);
  }
  for (const path of [
    "/api/v1/status",
    "/api/v1/organizations",
    "/api/v1/organizations/not-an-id/inventory",
    `/api/v1/organizations/${ORG}`,
    `/api/v1/organizations/${ORG}/..%2F..%2Factuator`,
    `/api/v1/organizations/${ORG}/%2e%2e/x`,
    `/api/v1/organizations/${ORG}//x`,
    "/actuator/prometheus",
  ]) assert.ok(!allowedPath(path), path);
  const { sent, run } = forwarding();
  assert.deepEqual(await code(await run(get("/api/v1/status"))), [404, "NOT_FOUND"]);
  assert.deepEqual(await code(await run(new Request(`${SITE}/api/v1/me`, { method: "DELETE" }))), [405, "METHOD_NOT_ALLOWED"]);
  assert.equal(sent.length, 0);
});

test("oversized or non-JSON bodies are refused, and an empty one is fine", async () => {
  const { sent, run } = forwarding();
  assert.deepEqual(await code(await run(post("/api/v1/me/account", "x".repeat(MAX_BODY_BYTES + 1)))), [413, "PAYLOAD_TOO_LARGE"]);
  assert.deepEqual(await code(await run(post("/api/v1/me/account", "a=1", { "Content-Type": "application/x-www-form-urlencoded" }))), [415, "UNSUPPORTED_MEDIA_TYPE"]);
  assert.equal(sent.length, 0);
  assert.equal((await run(post("/api/v1/me/account", undefined))).status, 200);
  assert.equal(sent[0]!.init.body, undefined);
});

test("an unreachable or redirecting server is reported as unreachable", async () => {
  const offline = forwarding({ fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch });
  assert.deepEqual(await code(await offline.run(get("/api/v1/me"))), [502, "SERVER_UNREACHABLE"]);
  const moved = forwarding({}, () => new Response(null, { status: 302, headers: { Location: "https://evil.example" } }));
  assert.deepEqual(await code(await moved.run(get("/api/v1/me"))), [502, "SERVER_UNREACHABLE"]);
});

test("a host's own web page is never passed on as the server's answer", async () => {
  const waking = forwarding({
    fetchImpl: (async () => new Response("<html>Waking up</html>", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } })) as unknown as typeof fetch,
  });
  assert.deepEqual(await code(await waking.run(get("/api/v1/me"))), [502, "SERVER_UNREACHABLE"]);
});

test("the sign-in routes pass on only what Rewind uses", () => {
  const route = (path: string) => signInRouteUrl(new URL(SITE + path), SITE)?.toString();
  assert.equal(route("/auth/login?returnTo=%2Fapp%2Fworkspace&scope=all&audience=x&connection=other"), `${SITE}/auth/login?returnTo=%2Fapp%2Fworkspace`);
  assert.equal(route("/auth/login?returnTo=https%3A%2F%2Fevil.example"), `${SITE}/auth/login?returnTo=%2Fapp`);
  assert.equal(route("/auth/logout?returnTo=https%3A%2F%2Fevil.example&federated"), `${SITE}/auth/logout?returnTo=${encodeURIComponent(`${SITE}/app`)}`);
  assert.equal(route("/auth/callback?code=c&state=s"), `${SITE}/auth/callback?code=c&state=s`);
  for (const path of ["/auth/access-token", "/auth/profile", "/auth/backchannel-logout"]) assert.equal(route(path), undefined, path);
});

test("no sign-in secret can reach the browser", () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"));
  for (const file of files) {
    const source = readFileSync(join(src, file), "utf8");
    assert.ok(!/NEXT_PUBLIC_(AUTH0|REWIND_API)/.test(source), `${file} exposes a sign-in setting`);
    if (/^["']use client["']/.test(source)) assert.ok(!/lib\/auth|AUTH0_|@auth0/.test(source), `${file} is browser code that touches the server side`);
  }
});

test("the sign-in library is never given the request whose body is forwarded", () => {
  // It reads the body of the request it is given, which fails once forwarding has read it.
  const route = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../app/api/v1/[...path]/route.ts"), "utf8");
  assert.match(route, /getSession\(caller\)/);
  assert.match(route, /accessToken\(auth, caller, renewed\)/);
});
