import { test } from "node:test";
import assert from "node:assert/strict";
import { filmSentences, landingStory } from "./story.ts";

test("the landing story is consistent with the engine", () => {
  const s = landingStory();
  assert.equal(s.recordedRight - s.recordedWrong, s.repeated);
  assert.equal(s.shelf, s.recordedRight, "the count agrees with the corrected records");
  const repeat = s.entries.find((e) => e.kind === "repeat")!;
  const first = s.entries.find((e) => e.kind === "first")!;
  assert.equal(repeat.qty, first.qty);
  assert.equal(repeat.shelf - repeat.records, s.repeated);
  assert.equal(s.entries.at(-1)!.records, s.recordedWrong);
  assert.equal(s.entries.at(-1)!.shelf, s.recordedRight);
  assert.equal(s.opening + s.entries.reduce((sum, e) => sum + e.qty, 0), s.recordedWrong);
});

test("the film's sentences carry the incident's own figures", () => {
  const s = landingStory();
  const [happened, wrong, fixed] = filmSentences();
  assert.match(happened, new RegExp(`\\b${s.repeated} .*beams? was recorded twice, ${s.secondsApart} seconds apart`));
  assert.ok(wrong.includes(String(s.recordedWrong)) && wrong.includes(String(s.shelf)) && wrong.includes(s.area));
  assert.match(fixed, /one correction/);
});
