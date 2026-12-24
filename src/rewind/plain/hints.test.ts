import { test } from "node:test";
import assert from "node:assert/strict";
import { HINT_TEXT, hintFor } from "./hints.ts";

test("a preview is found by visible name, ignoring case and spacing", () => {
  assert.match(hintFor("  Preview   the Fix ") ?? "", /nothing changes/i);
  assert.match(hintFor("Detailed 3D view") ?? "", /3D/);
});

test("controls whose label changes match by pattern", () => {
  assert.match(hintFor("Show full walls and roof") ?? "", /walls/i);
  assert.match(hintFor("Measure frame time in this window") ?? "", /smoothly/i);
});

test("an unknown or empty control gets no preview rather than a vague one", () => {
  assert.equal(hintFor(""), null);
  assert.equal(hintFor("Quantum flux capacitor"), null);
});

test("every preview is short, plain and free of em dashes", () => {
  for (const [name, text] of Object.entries(HINT_TEXT)) {
    assert.ok(text.length <= 75, `${name} is too long`);
    assert.ok(!text.includes(String.fromCharCode(0x2014)), `${name} has an em dash`);
    assert.ok(!/\b(ledger|posting|compensation|fingerprint|SKU|idempoten)/i.test(text), `${name} uses a technical term`);
  }
});
