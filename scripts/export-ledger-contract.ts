// Regenerates the shared Java and TypeScript ledger contract files from the demo state.
// Usage (repository root): node scripts/export-ledger-contract.ts
import { writeFileSync } from "node:fs";
import { createDemoState } from "../src/rewind/model/fixtures.ts";
import { buildLedgerExpectations, buildLedgerFixture, EXPECTATIONS_PATH, FIXTURE_PATH, toJson } from "../src/rewind/contracts/ledger-contract.ts";

const state = createDemoState();
writeFileSync(FIXTURE_PATH, toJson(buildLedgerFixture(state)));
writeFileSync(EXPECTATIONS_PATH, toJson(buildLedgerExpectations(state)));
console.log(`Wrote ${FIXTURE_PATH} and ${EXPECTATIONS_PATH}`);
