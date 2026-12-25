import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import * as s from "./schemas.ts";
import { createClient, outcomeUnknown, type ApiFailure, type ClientDeps } from "./client.ts";
import { attemptFor } from "./attempts.ts";

const here = dirname(fileURLToPath(import.meta.url));
// Responses captured from the real Java service on PostgreSQL, over the fictional starter data.
const samples = JSON.parse(readFileSync(join(here, "fixtures/server-samples.json"), "utf8")) as Record<string, { status: number; body: unknown }>;
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const SHAPES: Record<string, z.ZodType> = {
  starterNone: s.starterSchema,
  starterLoaded: s.starterSchema,
  emptyInventory: s.pageOf(s.stockSchema),
  facilities: z.array(s.facilitySchema),
  products: s.pageOf(s.productSchema),
  inventory: s.pageOf(s.stockSchema),
  transactions: s.transactionPageSchema,
  transaction: s.transactionDetailSchema,
  incidents: s.pageOf(s.incidentSchema),
  incident: s.incidentSchema,
  duplicates: s.pageOf(s.duplicateSchema),
  counts: s.pageOf(s.physicalCountSchema),
  history: s.historySchema,
  retrospective: s.retrospectiveSchema,
  assessment: s.assessmentSchema,
  assessmentApplied: s.assessmentSchema,
  preview: s.previewSchema,
  previewNotEligible: s.previewSchema,
  movement: s.movementSchema,
  approval: s.approvalSchema,
  verification: s.verificationSchema,
  recoveries: s.pageOf(s.recoverySchema),
  audit: s.pageOf(s.auditSchema),
  rejections: s.pageOf(s.rejectionSchema),
  versionConflict: s.apiErrorSchema,
  stalePreview: s.apiErrorSchema,
  validationError: s.apiErrorSchema,
  forbidden: s.apiErrorSchema,
};

test("every response the real server sent matches its schema", () => {
  for (const [name, schema] of Object.entries(SHAPES)) {
    const sample = samples[name];
    assert.ok(sample, `no sample for ${name}`);
    const parsed = schema.safeParse(sample.body);
    assert.ok(parsed.success, `${name}: ${parsed.success ? "" : parsed.error.message}`);
  }
});

test("a missing, unexpected or mistyped field makes the whole answer invalid", () => {
  const stock = (samples.inventory!.body as { items: Record<string, unknown>[] }).items[0]!;
  assert.ok(s.stockSchema.safeParse(stock).success);
  assert.ok(!s.stockSchema.safeParse({ ...stock, secret: 1 }).success, "unexpected field");
  assert.ok(!s.stockSchema.safeParse({ ...stock, quantity: "12" }).success, "mistyped field");
  assert.ok(!s.stockSchema.safeParse({ ...stock, quantity: 1.5 }).success, "stock is whole units");
  const without: Record<string, unknown> = { ...stock };
  delete without.quantity;
  assert.ok(!s.stockSchema.safeParse(without).success, "missing quantity is not the same as unknown");
  assert.ok(s.stockSchema.safeParse({ ...stock, quantity: null }).success, "unknown is allowed, as null");
});

const respond = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

interface Call {
  url: string;
  init: RequestInit;
}
function server(answers: (() => Response | Promise<never>)[], extra: Partial<ClientDeps> = {}) {
  const calls: Call[] = [];
  const client = createClient({
    baseUrl: "https://api.rewind.example",
    organizationId: ORG,
    person: () => "person-a",
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!;
      return answer();
    }) as unknown as typeof fetch,
    ...extra,
  });
  return { client, calls };
}
const sample = (name: string) => () => respond(samples[name]!.body, samples[name]!.status);
const header = (call: Call, name: string) => (call.init.headers as Record<string, string>)[name];

test("a read goes to the chosen workspace through this site, with no token and only the filters given", async () => {
  const { client, calls } = server([sample("transactions")]);
  const result = await client.transactions({ sku: "SKU-20193", zone: "", page: 0, size: 25 });
  assert.ok(result.ok);
  const url = new URL(calls[0]!.url);
  assert.equal(url.pathname, `/api/v1/organizations/${ORG}/transactions`);
  assert.deepEqual([...url.searchParams.keys()].sort(), ["page", "size", "sku"]);
  assert.equal(header(calls[0]!, "X-Rewind-Person"), "person-a");
  assert.equal(header(calls[0]!, "Authorization"), undefined);
  assert.equal(calls[0]!.init.credentials, "same-origin");
  assert.equal(calls[0]!.init.cache, "no-store");
  assert.equal(calls[0]!.init.method, "GET");
});

test("path values are encoded and a workspace id must be a real id", async () => {
  const { client, calls } = server([sample("transaction")]);
  await client.transaction("../../me");
  assert.ok(calls[0]!.url.endsWith("/transactions/..%2F..%2Fme"), calls[0]!.url);
  assert.throws(() => createClient({ baseUrl: "https://a.example", organizationId: "../x", person: () => "t" }));
});

test("a write is sent once, with its idempotency key, and a refused sign-in is reported", async () => {
  const sent = server([sample("approval")]);
  assert.ok((await sent.client.approve("INC-4471", { previewId: ORG, planDigest: "d", acknowledgeMissingEvidence: true }, "web-key-000001")).ok);
  assert.equal(header(sent.calls[0]!, "Idempotency-Key"), "web-key-000001");

  const refused = server([() => respond({}, 401)]);
  const result = await refused.client.facilities();
  assert.equal(refused.calls.length, 1);
  assert.ok(!result.ok && result.error.kind === "refused" && result.error.status === 401);
});

test("when this site cannot reach the server the answer is unknown, not a refusal", async () => {
  for (const status of [502, 504]) {
    const result = await server([() => respond({}, status)]).client.facilities();
    assert.deepEqual(result, { ok: false, error: { kind: "unreachable" } });
  }
});

test("server refusals are typed, with the server's code, details and wait time", async () => {
  const conflict = await server([sample("versionConflict")]).client.recordMovement(
    { transactionId: "TX-1", type: "receipt", facility: "rtm", zone: "STO-B", sku: "SKU-20193", quantity: 1, documentRef: "D", expectedPositionVersion: 1 },
    "web-key-000002",
  );
  assert.ok(!conflict.ok && conflict.error.kind === "refused");
  assert.equal(conflict.error.code, "VERSION_CONFLICT");
  assert.equal(typeof conflict.error.details.currentVersion, "number");

  const limited = await server([() => respond({ unexpected: true }, 429, { "Retry-After": "12" })]).client.facilities();
  assert.ok(!limited.ok && limited.error.kind === "refused");
  assert.equal(limited.error.code, "UNRECOGNISED");
  assert.equal(limited.error.retryAfterSeconds, 12);
});

test("no answer, a garbled answer and a signed-out person are failures, never data", async () => {
  const offline = await server([() => Promise.reject(new TypeError("fetch failed"))]).client.inventory({});
  assert.deepEqual(offline, { ok: false, error: { kind: "unreachable" } });
  const html = await server([() => new Response("<html>", { status: 200 })]).client.inventory({});
  assert.deepEqual(html, { ok: false, error: { kind: "invalid-response" } });
  const wrong = await server([() => respond({ items: "none" })]).client.inventory({});
  assert.deepEqual(wrong, { ok: false, error: { kind: "invalid-response" } });
  const none = server([sample("inventory")], { person: () => null });
  assert.deepEqual(await none.client.inventory({}), { ok: false, error: { kind: "signed-out" } });
  assert.equal(none.calls.length, 0);
});

test("an abandoned request is reported as abandoned and not sent", async () => {
  const gone = new AbortController();
  gone.abort();
  const { client, calls } = server([sample("inventory")]);
  assert.deepEqual(await client.inventory({}, gone.signal), { ok: false, error: { kind: "aborted" } });
  assert.equal(calls.length, 0);
});

test("a failed write is only 'maybe applied' when the server's decision is not known", () => {
  const refused = (status: number, code: string): ApiFailure => ({ kind: "refused", status, code, fieldErrors: [], details: {}, retryAfterSeconds: null });
  for (const e of [{ kind: "unreachable" }, { kind: "aborted" }, { kind: "invalid-response" }, refused(500, "INTERNAL_ERROR"), refused(502, "UNRECOGNISED")] as ApiFailure[]) {
    assert.ok(outcomeUnknown(e), JSON.stringify(e));
  }
  for (const e of [{ kind: "signed-out" }, refused(409, "STALE_PREVIEW"), refused(429, "RATE_LIMITED"), refused(503, "TEMPORARILY_UNAVAILABLE")] as ApiFailure[]) {
    assert.ok(!outcomeUnknown(e), JSON.stringify(e));
  }
});

test("the same request keeps its identifiers; a changed one gets new ones", () => {
  let n = 0;
  const random = () => `${String((n += 1)).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const first = attemptFor(null, "receipt|rtm|STO-B|SKU-1|5|DOC|v3", random);
  assert.equal(attemptFor(first, first.intent, random), first);
  const changed = attemptFor(first, "receipt|rtm|STO-B|SKU-1|6|DOC|v3", random);
  assert.notEqual(changed.idempotencyKey, first.idempotencyKey);
  assert.notEqual(changed.transactionId, first.transactionId);
  assert.match(first.idempotencyKey, /^[A-Za-z0-9._:-]{8,128}$/);
  assert.match(first.transactionId, /^TX-W-[0-9A-F]{12}$/);
  assert.match(attemptFor(null, "x").transactionId, /^TX-W-[0-9A-F]{12}$/);
});

test("server data code cannot reach the guest demo, its data or browser storage", () => {
  for (const file of readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const source = readFileSync(join(here, file), "utf8");
    for (const m of source.matchAll(/from\s+"([^"]+)"/g)) assert.ok(!/session|simulation|\/model|ledger|fixtures/.test(m[1]!), `${file} imports ${m[1]}`);
    assert.ok(!/localStorage|sessionStorage|indexedDB/.test(source), `${file} touches browser storage`);
  }
});
