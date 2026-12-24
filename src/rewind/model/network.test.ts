import assert from "node:assert/strict";
import { test } from "node:test";
import { facilities, networkSites, createDemoState, HUB_NAME } from "./fixtures.ts";
import { fmtLocalTime } from "./format.ts";

test("the four warehouses keep their codes and order, and Dallas is the hub", () => {
  assert.deepEqual(facilities.map((f) => [f.id, f.city]), [["den", "Los Angeles"], ["col", "Chicago"], ["aus", "Atlanta"], ["rtm", "Dallas"]]);
  assert.equal(HUB_NAME, "Dallas Hub");
});

test("every place is inside the contiguous United States and carries a US time zone", () => {
  for (const p of [...facilities, ...networkSites]) {
    assert.ok(p.lat > 24 && p.lat < 50 && p.lon > -125 && p.lon < -66, `${p.city} coordinates`);
    assert.match(p.timeZone, /^America\//, `${p.city} time zone`);
  }
});

test("map-only sites are not warehouses: no stock, areas or records", () => {
  const state = createDemoState();
  const ids = new Set(networkSites.map((s) => s.id));
  assert.deepEqual(networkSites.map((s) => s.city), ["San Jose", "New York"]);
  assert.equal(state.facilities.length, 4);
  assert.ok(!state.zones.some((z) => ids.has(z.facilityId)) && !state.transactions.some((t) => ids.has(t.facilityId)));
});

test("local time follows each site's zone while the record stays in UTC", () => {
  const at = "2026-11-30T14:04:51.000Z";
  const local = (city: string) => fmtLocalTime(at, facilities.find((f) => f.city === city)!.timeZone);
  assert.equal(local("Dallas"), "08:04 CST");
  assert.equal(local("Los Angeles"), "06:04 PST");
  assert.equal(local("Atlanta"), "09:04 EST");
});
