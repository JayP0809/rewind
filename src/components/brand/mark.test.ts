import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { REWIND_MARK_PATH } from "./mark.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

test("the static logo files use exactly the same geometry", () => {
  for (const file of ["src/app/icon.svg", "public/brand/rewind-mark.svg"]) {
    const svg = read(file);
    assert.ok(svg.includes(`d="${REWIND_MARK_PATH}"`), file);
    assert.ok(svg.includes('viewBox="0 0 100 100"') && svg.includes('fill-rule="evenodd"'), file);
  }
});
