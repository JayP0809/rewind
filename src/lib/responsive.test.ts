// Static guards for the layout rules behind the 2026-12-07 responsive fix. They
// cannot render CSS; scripts/responsive-audit.js measures the real layout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const cssFiles = (dir: string): string[] =>
  readdirSync(new URL(`../${dir}`, import.meta.url)).flatMap((n) => {
    const p = join(dir, n);
    return statSync(new URL(`../${p}`, import.meta.url)).isDirectory() ? cssFiles(p) : p.endsWith(".css") ? [p] : [];
  });
/** The declarations of the first rule with exactly this selector. */
const rule = (css: string, selector: string) => new RegExp(`(^|\\n)${selector.replace(/[.[\]>*]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";

test("the shell can never be wider than the window", () => {
  const css = read("app-shell/AppShell.module.css");
  // The tabs column is the only flexible one; brand, mode switch, page controls and tools are `auto`.
  assert.match(rule(css, ".shell"), /grid-template-columns: auto auto minmax\(0, 1fr\) auto auto;/);
  assert.match(rule(css, ".stage"), /min-width: 0;/);
  assert.match(rule(css, ".nav"), /min-width: 0;/);
  assert.match(rule(css, ".nav"), /container: shellnav \/ inline-size;/, "navigation tiers follow the room the tabs have");
});

test("no global scaling is used to make the app fit", () => {
  for (const f of ["app/globals.css", ...cssFiles("app-shell"), ...cssFiles("views")]) {
    const css = read(f);
    assert.doesNotMatch(css, /(^|[\s;{])zoom\s*:/, `${f}: CSS zoom`);
    assert.doesNotMatch(css, /(html|body|:root)[^{}]*\{[^}]*(scale\s*[(:]|font-size\s*:\s*\d+(\.\d+)?(vw|vh|%))/, `${f}: root scaling`);
  }
});

test("application workspaces size against their panel, not the window height", () => {
  for (const f of cssFiles("app-shell")) {
    for (const m of read(f).matchAll(/max-height:\s*([^;]*\d(?:vh|dvh)[^;]*);/g))
      assert.match(m[1]!, /calc\(100vh - 32px\)/, `${f}: only the modal dialog may use the window height (${m[1]})`);
  }
});
