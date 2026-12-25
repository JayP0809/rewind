import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ID_PATTERN, canApprove, checkMovement, type MovementDraft } from "./rules.ts";
import { previewSchema } from "./schemas.ts";
import type { ApiFailure } from "./client.ts";
import { CHECK_PLAIN, ELIGIBILITY_PLAIN, actionLabel, failureMessage, reasonLabel } from "../plain/workspace.ts";
import { ELIGIBILITY } from "./schemas.ts";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "../..");
const samples = JSON.parse(readFileSync(join(here, "fixtures/server-samples.json"), "utf8"));

const draft = (patch: Partial<MovementDraft> = {}): MovementDraft => ({ kind: "receipt", units: "5", documentRef: "PO-1", ...patch });

test("a movement takes its sign from what happened, and cannot drop stock below zero", () => {
  assert.deepEqual(checkMovement(draft(), { quantity: 10 }), { ok: true, quantity: 5, after: 15, documentRef: "PO-1" });
  assert.deepEqual(checkMovement(draft({ kind: "sale" }), { quantity: 10 }), { ok: true, quantity: -5, after: 5, documentRef: "PO-1" });
  assert.equal(checkMovement(draft({ kind: "adjust-down", units: "10" }), { quantity: 10 }).ok, true);
  assert.equal(checkMovement(draft({ kind: "adjust-down", units: "11" }), { quantity: 10 }).ok, false);
  assert.equal(checkMovement(draft({ kind: "adjust-up" }), { quantity: 0 }).ok, true);
});

test("unknown stock is never treated as zero, and bad input is not sent", () => {
  assert.equal(checkMovement(draft(), { quantity: null }).ok, false);
  assert.equal(checkMovement(draft(), null).ok, false);
  for (const units of ["", "0", "-1", "1.5", "1e3", "abc", "1000001"]) assert.equal(checkMovement(draft({ units }), { quantity: 10 }).ok, false, units);
  for (const documentRef of ["", "has space", "PO_1", "PO/1", "-PO", "PO--1", "x".repeat(65)]) assert.equal(checkMovement(draft({ documentRef }), { quantity: 10 }).ok, false, documentRef);
});

test("references follow the same rule the server applies", () => {
  const formats = readFileSync(join(src, "../backend/src/main/java/dev/rewind/api/Formats.java"), "utf8");
  const rule = /BUSINESS_ID = "([^"]+)"/.exec(formats)?.[1];
  assert.ok(rule);
  for (const value of ["TX-88214", "PO-5012", "A", "a-1-b", "PO_1", "PO.1", "PO:1", "PO/1", "-A", "A-", "A--B", "", "A B"]) {
    assert.equal(ID_PATTERN.test(value), new RegExp(rule).test(value), value);
  }
});

test("only a current, eligible preview can be approved, and missing evidence must be acknowledged", () => {
  const preview = previewSchema.parse(samples.preview.body);
  const expires = Date.parse(preview.expiresAt!);
  assert.deepEqual(canApprove(preview, expires - 1000), { ok: true, needsAcknowledgement: true });
  assert.deepEqual(canApprove(preview, expires), { ok: false, why: "expired" });
  assert.deepEqual(canApprove(previewSchema.parse(samples.previewNotEligible.body), 0), { ok: false, why: "not-approvable" });
});

const refused = (status: number, code: string, retryAfterSeconds: number | null = null): ApiFailure => ({ kind: "refused", status, code, fieldErrors: [], details: {}, retryAfterSeconds });
const FAILURES: ApiFailure[] = [
  { kind: "signed-out" },
  { kind: "unreachable" },
  { kind: "aborted" },
  { kind: "invalid-response" },
  refused(401, "INVALID_TOKEN"),
  refused(403, "ACCESS_DENIED"),
  refused(404, "NOT_FOUND"),
  refused(409, "VERSION_CONFLICT"),
  refused(409, "STALE_PREVIEW"),
  refused(409, "ALREADY_RECOVERED"),
  refused(429, "RATE_LIMITED", 30),
  refused(500, "INTERNAL_ERROR"),
  refused(503, "TEMPORARILY_UNAVAILABLE"),
  refused(418, "SOMETHING_NEW"),
];

const plain = (text: string) => {
  assert.ok(!/[–—]/.test(text), `dash in: ${text}`);
  assert.ok(!/\b(JWT|token|issuer|idempotency|fingerprint|HTTP|JSON|API|40\d|50\d)\b/i.test(text), `jargon in: ${text}`);
};

test("every failure is explained in plain words", () => {
  for (const error of FAILURES) {
    for (const write of [false, true]) {
      const m = failureMessage(error, write);
      assert.ok(m.headline && m.detail);
      plain(`${m.headline} ${m.detail}`);
    }
  }
  assert.match(failureMessage(refused(429, "RATE_LIMITED", 30)).detail, /30 seconds/);
});

test("an unanswered change is reported as unknown, never as not saved", () => {
  for (const error of [{ kind: "unreachable" }, { kind: "aborted" }, { kind: "invalid-response" }, refused(500, "INTERNAL_ERROR")] as ApiFailure[]) {
    const m = failureMessage(error, true);
    assert.match(`${m.headline} ${m.detail}`, /do not know whether that was saved/i);
    assert.doesNotMatch(m.detail, /Nothing was (changed|saved|recorded)/);
    assert.ok(m.retry);
  }
});

test("server codes have plain labels", () => {
  for (const e of ELIGIBILITY) assert.ok(ELIGIBILITY_PLAIN[e], e);
  for (const check of samples.assessment.body.checks) assert.ok(CHECK_PLAIN[check.code], check.code);
  for (const check of samples.verification.body.checks) assert.ok(CHECK_PLAIN[check.code], check.code);
  for (const text of Object.values(CHECK_PLAIN)) plain(text);
  for (const event of samples.audit.body.items) plain(actionLabel(event.action));
  // Every action the Java service records has its own wording, read from its source.
  const java = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? java(join(dir, e.name)) : readFileSync(join(dir, e.name), "utf8"))).join("");
  const actions = new Set([...java(join(src, "../backend/src/main/java")).matchAll(/"((?:inventory|recovery|workspace)\.[a-z_]+)"/g)].map((m) => m[1]!));
  assert.ok(actions.size >= 9);
  for (const action of actions) assert.notEqual(actionLabel(action), action.replace(/[._]+/g, " "), `no wording for ${action}`);
  assert.equal(actionLabel("something.new_thing"), "something new thing");
  assert.equal(reasonLabel("STALE_PREVIEW"), "The preview is out of date");
});

const sources = (dir: string) => readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts")).map((f) => ({ f, source: readFileSync(join(dir, f), "utf8") }));

test("signed-in screens cannot show demo data: they import none of it and use no browser storage", () => {
  const screens = sources(join(src, "app-shell/workspace"));
  assert.ok(screens.length >= 8);
  for (const { f, source } of screens) {
    for (const m of source.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(!/rewind\/(session|simulation|ledger|activity|spatial)|rewind\/model\/(fixtures|engine|types)|prototypes\/shared\/session|fixtures/.test(m[1]!), `${f} imports ${m[1]}`);
    }
    assert.ok(!/localStorage|sessionStorage/.test(source), `${f} touches browser storage`);
  }
});

test("the gate clears everything when the person or workspace changes", () => {
  const gate = readFileSync(join(src, "app-shell/workspace/WorkspaceGate.tsx"), "utf8");
  assert.match(gate, /key=\{`\$\{connection\.userId\}:\$\{connection\.organizationId\}`\}/);
  const account = readFileSync(join(src, "app-shell/account/SessionAccount.tsx"), "utf8");
  // A request is only ever made for the person whose workspace is on screen.
  assert.match(account, /current\.current === who \? who : null/);
  assert.match(account, /state\.person !== identity\.person/);
});
