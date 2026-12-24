import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { describe, evidenceRows, moments, type Names } from "../plain/security.ts";
import { BASE_STATE, DEMO_APPROVER, materialize, INITIAL_DATA } from "../session/session.ts";
import { csvCell, toCsv, type SecurityAlert } from "./alerts.ts";
import { EXAMPLES, guestAlerts, guestExport, parseResolutions } from "./guest.ts";
import * as rules from "./rules.ts";

const java = readFileSync(new URL("../../../backend/src/main/java/dev/rewind/monitoring/Rule.java", import.meta.url), "utf8");
const names: Names = { product: (s) => s, place: (f, z) => `${f} ${z}`, person: () => "A member of this workspace" };
const recovered = materialize({ ...INITIAL_DATA, recoveries: [{ incidentId: "INC-4471", approvedBy: DEMO_APPROVER }] });

test("the browser states the same rules as the server", () => {
  const declared = [...java.matchAll(/^ {2}([A-Z_]+)\(Severity\.(\w+), (\d+), (null|Duration\.of(Minutes|Hours)\((\d+)\))\)[,;]/gm)];
  const server = Object.fromEntries(
    declared.map(([, name, severity, threshold, window, unit, amount]) => [
      name,
      { severity: severity!.toLowerCase(), threshold: Number(threshold), windowMinutes: window === "null" ? null : Number(amount) * (unit === "Hours" ? 60 : 1) },
    ]),
  );
  assert.deepEqual(server, rules.RULES);
  for (const name of ["LARGE_UNITS", "LARGE_SHARE_UNITS", "LARGE_SHARE_PERCENT", "URGENT_SHARE_PERCENT"] as const) {
    assert.match(java, new RegExp(`int ${name} = ${rules[name]};`));
  }
});

test("the demo finds its open duplicate in the ledger and closes it when the ledger is corrected", () => {
  const before = guestAlerts(BASE_STATE, {}).filter((a) => a.rule === "DUPLICATE_ENTRY");
  assert.equal(before.length, 1);
  assert.equal(before[0]!.status, "open");
  assert.deepEqual(before[0]!.evidence.transactions, ["TX-88213", "TX-88214"]);
  assert.equal(before[0]!.evidence.secondsApart, 12);
  assert.equal(before[0]!.evidence.incidentRef, "INC-4471");
  const after = guestAlerts(recovered, {}).filter((a) => a.rule === "DUPLICATE_ENTRY");
  assert.deepEqual([after[0]!.status, after[0]!.resolution], ["resolved", "corrected"]);
});

test("every fictional example is labelled, meets its own rule and names no one", () => {
  for (const alert of EXAMPLES) {
    const rule = rules.RULES[alert.rule as rules.RuleId];
    assert.equal(alert.evidence.example, true);
    assert.equal(alert.evidence.userId, undefined);
    assert.ok(alert.occurrences >= rule.threshold, alert.id);
    if (rule.windowMinutes !== null) {
      assert.ok(Date.parse(alert.lastActivityAt) - Date.parse(alert.firstActivityAt) <= rule.windowMinutes * 60_000, alert.id);
    }
    assert.equal(moments(alert).reduce((n, m) => n + m.count, 0), alert.occurrences);
  }
});

test("open alerts come most urgent first, and closing one records the conclusion", () => {
  const all = guestAlerts(BASE_STATE, {});
  assert.deepEqual(all.map((a) => a.severity), ["high", "high", "medium", "medium", "low"]);
  const closed = guestAlerts(BASE_STATE, { "example-outsider": "false_alarm" }).find((a) => a.id === "example-outsider")!;
  assert.deepEqual([closed.status, closed.resolution], ["resolved", "false_alarm"]);
});

test("saved choices are accepted only when entirely as expected", () => {
  const good = JSON.stringify({ version: 1, resolutions: { "example-flood": "expected" } });
  assert.deepEqual(parseResolutions(good), { "example-flood": "expected" });
  for (const bad of [
    "not json",
    "[]",
    JSON.stringify({ version: 2, resolutions: {} }),
    JSON.stringify({ version: 1, resolutions: {}, extra: 1 }),
    JSON.stringify({ version: 1, resolutions: { "example-flood": "corrected" } }),
    JSON.stringify({ version: 1, resolutions: { "made-up": "expected" } }),
  ]) {
    assert.deepEqual(parseResolutions(bad), {}, bad);
  }
});

test("every rule has its own plain wording and no invented cause", () => {
  for (const rule of Object.keys(rules.RULES).filter((r) => !r.startsWith("SIGN"))) {
    const alert: SecurityAlert = { ...EXAMPLES[0]!, rule, evidence: {} };
    const told = describe(alert, names);
    const all = Object.values(told).join(" ");
    assert.notEqual(told.title, "Something needs a look", rule);
    assert.doesNotMatch(all, /\u2014|\u2013|\b(attack|hack|theft|fraud|malicious|stolen)/i, rule);
  }
  assert.equal(describe({ ...EXAMPLES[0]!, rule: "NEW_RULE" }, names).title, "Something needs a look");
  const duplicate = guestAlerts(BASE_STATE, {}).find((a) => a.rule === "DUPLICATE_ENTRY")!;
  assert.match(describe(duplicate, names).what, /-86 units was recorded twice, 12 seconds apart/);
  assert.ok(evidenceRows(duplicate, names).some(([label, value]) => label === "Entries" && value === "TX-88213, TX-88214"));
});

test("exports are labelled fictional and cannot start a spreadsheet formula", () => {
  assert.equal(csvCell("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
  assert.equal(csvCell(-86), "-86");
  assert.equal(toCsv([{ a: 'say "no"', b: null }]), 'a,b\r\n"say ""no""",\r\n');
  const file = guestExport("alerts", "json", guestAlerts(BASE_STATE, {}), [], {});
  assert.equal(file.filename, "rewind-demo-alerts.json");
  assert.ok((JSON.parse(file.content) as { data: string }[]).every((row) => row.data === "fictional demo"));
  assert.match(guestExport("audit", "csv", [], [{ incidentId: "INC-4471", approvedBy: DEMO_APPROVER }], {}).content, /INC-4471/);
  assert.match(guestExport("events", "csv", [], [], {}).content, /3f9c2a17/);
});
