import { test } from "node:test";
import assert from "node:assert/strict";
import { stageFor, TOUR } from "./tour.ts";

test("the tour is the four stages, each with one short sentence and no em dash", () => {
  assert.deepEqual(TOUR.map((s) => s.label), ["Discover", "Understand", "Rewind", "Verify"]);
  for (const s of TOUR) {
    assert.ok(s.text.length <= 60, `${s.key} is too long`);
    assert.ok(!s.text.includes(String.fromCharCode(0x2014)), `${s.key} has an em dash`);
  }
});

test("each stage's link leads to a page of that stage", () => {
  TOUR.forEach((s, i) => assert.equal(stageFor(s.href.split("?")[0]!, s.key === "verify"), i, s.key));
});

test("once the incident is fixed, the pages that show the result are the last stage", () => {
  assert.equal(stageFor("/app", false), 0);
  assert.equal(stageFor("/app", true), 3);
  assert.equal(stageFor("/app/recovery", false), 2);
  assert.equal(stageFor("/app/recovery", true), 3);
  assert.equal(stageFor("/app/investigation", true), 1);
});

test("pages off the path have no stage", () => {
  for (const p of ["/app/transactions", "/app/world", "/app/workspace", "/app/simulation", "/app/security"]) assert.equal(stageFor(p, false), -1, p);
});
