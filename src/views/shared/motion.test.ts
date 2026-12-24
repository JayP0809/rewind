import { test } from "node:test";
import assert from "node:assert/strict";
import { prefersReducedMotion } from "./motion.ts";

test("normal motion unless the browser asks for less or the page is opened with ?motion=reduced", () => {
  assert.equal(prefersReducedMotion(false, ""), false);
  assert.equal(prefersReducedMotion(false, "?view=twin"), false);
  assert.equal(prefersReducedMotion(false, "?motion=reduced"), true);
  assert.equal(prefersReducedMotion(true, ""), true);
  // The override can only add the accessible path, never remove a user's preference.
  assert.equal(prefersReducedMotion(true, "?motion=full"), true);
  assert.equal(prefersReducedMotion(false, "?motion=full"), false);
});
