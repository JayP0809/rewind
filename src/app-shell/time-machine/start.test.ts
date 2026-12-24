import { test } from "node:test";
import assert from "node:assert/strict";
import { SCENARIO_INCIDENT_ID } from "../../rewind/model/fixtures.ts";
import { BASE_STATE, INITIAL_SESSION, loadSession, materialize, sessionReducer } from "../../rewind/session/session.ts";
import { parseTimeMachineParams } from "../../rewind/session/params.ts";
import { startingParams } from "./start.ts";

const bare = () => parseTimeMachineParams({});
const recovered = () => sessionReducer(sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: SCENARIO_INCIDENT_ID }), { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
/** What the browser does on reload: the fixed session is written to storage and read back. */
const restored = () => loadSession(JSON.stringify(recovered().data)).session;

test("a bare link opens on the open incident, scoped to its product and area, comparing before with after", () => {
  const start = startingParams(bare(), BASE_STATE);
  const inc = BASE_STATE.incidents.find((i) => i.id === SCENARIO_INCIDENT_ID)!;
  assert.equal(start.incident, SCENARIO_INCIDENT_ID);
  assert.equal(start.at, `after:${inc.duplicateTxnId}`);
  assert.equal(start.vs, `before:${inc.duplicateTxnId}`);
  assert.equal(start.scope.sku, inc.sku);
  assert.equal(start.scope.facility, inc.facilityId);
  assert.ok(start.scope.zone);
});

test("with no open incident the latest state shows, unchanged", () => {
  const state = materialize(recovered().data);
  assert.deepEqual(startingParams(bare(), state), bare());
  assert.equal(startingParams(bare(), state).at, null);
});

test("every explicit choice in the link is kept as given", () => {
  const cases: Record<string, string>[] = [
    { at: "after:TX-88190" },
    { at: "latest" },
    { vs: "before:TX-88214" },
    { sku: "SKU-10432" },
    { facility: "den" },
    { zone: "PCK" },
    { incident: SCENARIO_INCIDENT_ID, at: "after:TX-88190" },
  ];
  for (const raw of cases) {
    const given = parseTimeMachineParams(raw);
    const start = startingParams(given, BASE_STATE);
    assert.equal(start.at, given.at, JSON.stringify(raw));
    assert.deepEqual(start.scope, given.scope, JSON.stringify(raw));
    if (!raw.incident) assert.equal(start.incident, null, "no incident is added to a link that chose something else");
  }
});

test("a link naming an incident opens on it even when it is already fixed", () => {
  const state = materialize(recovered().data);
  const start = startingParams(parseTimeMachineParams({ incident: SCENARIO_INCIDENT_ID }), state);
  assert.equal(start.incident, SCENARIO_INCIDENT_ID);
  assert.ok(start.at?.startsWith("after:"));
});

test("a restored session decides the start: fixed shows the latest state, a fresh session shows the incident", () => {
  assert.equal(startingParams(bare(), materialize(restored().data)).incident, null);
  assert.equal(startingParams(bare(), materialize(loadSession(null).session.data)).incident, SCENARIO_INCIDENT_ID);
});

test("the state a page sees before the saved session loads is the starting demo, so the start must be chosen again", () => {
  // The server and the first client render use INITIAL_SESSION; the browser's saved session arrives after hydration.
  const first = startingParams(bare(), materialize(INITIAL_SESSION.data));
  const live = startingParams(bare(), materialize(restored().data));
  assert.notDeepEqual(first, live);
});

test("unusable saved data falls back to the starting demo with a notice, and the incident view", () => {
  for (const stored of ["{not json", JSON.stringify({ version: 1, seed: 1, recoveries: [] }), JSON.stringify({ ...recovered().data, recoveries: [{ incidentId: "INC-0000", approvedBy: "x" }] })]) {
    const { session, discarded } = loadSession(stored);
    assert.ok(discarded);
    assert.ok(session.notice);
    assert.equal(startingParams(bare(), materialize(session.data)).incident, SCENARIO_INCIDENT_ID);
  }
});

test("a fixed and a restored session agree on the figures", () => {
  assert.deepEqual(materialize(restored().data).transactions, materialize(recovered().data).transactions);
});
