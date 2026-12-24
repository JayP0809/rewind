// Known vulnerabilities in dependencies, at no cost: npm's own audit for the frontend and the
// public OSV database (osv.dev) for the Java libraries. Only package names and versions are sent.
// Exit code 1 means something that ships has a known vulnerability; findings in build and test
// tools are listed but do not fail.
//
//   npm run scan:deps        (the Java part needs a JDK for the Maven Wrapper)
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let shipped = 0;

function npmAudit(args) {
  const run = spawnSync("npm", ["audit", "--json", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const report = JSON.parse(run.stdout || "{}");
  if (!report.metadata) throw new Error(`npm audit did not answer: ${(report.message ?? run.stderr).slice(0, 200)}`);
  return Object.values(report.vulnerabilities ?? {});
}

const production = npmAudit(["--omit=dev"]);
const all = npmAudit([]);
console.log(`npm, shipped packages: ${production.length} with known vulnerabilities`);
console.log(`npm, development tools only: ${all.length - production.length} (${all.map((v) => v.name).join(", ") || "none"})`);
shipped += production.length;

const dir = mkdtempSync(join(tmpdir(), "rewind-deps-"));
try {
  const list = join(dir, "dependencies.txt");
  execFileSync("./mvnw", ["-q", "-B", "-ntp", "dependency:list", `-DoutputFile=${list}`], { cwd: "backend", stdio: ["ignore", "inherit", "inherit"] });
  const dependencies = [...readFileSync(list, "utf8").matchAll(/^\s+([\w.-]+):([\w.-]+):jar:(?:[\w.-]+:)?([\w.-]+):(compile|runtime|test|provided)/gm)].map(
    ([, group, artifact, version, scope]) => ({ name: `${group}:${artifact}`, version, ships: scope === "compile" || scope === "runtime" }),
  );
  if (!dependencies.length) throw new Error("No Java dependencies were listed");
  const response = await fetch("https://api.osv.dev/v1/querybatch", {
    method: "POST",
    body: JSON.stringify({ queries: dependencies.map((d) => ({ package: { ecosystem: "Maven", name: d.name }, version: d.version })) }),
  });
  if (!response.ok) throw new Error(`OSV answered ${response.status}`);
  const { results } = await response.json();
  const vulnerable = dependencies.flatMap((d, i) => (results[i]?.vulns?.length ? [{ ...d, ids: results[i].vulns.map((v) => v.id) }] : []));
  console.log(`Java: ${dependencies.length} libraries checked (${dependencies.filter((d) => d.ships).length} shipped)`);
  for (const v of vulnerable) console.log(`  ${v.ships ? "SHIPPED" : "test only"} ${v.name}:${v.version} ${v.ids.join(" ")}`);
  if (!vulnerable.length) console.log("  no known vulnerabilities");
  shipped += vulnerable.filter((v) => v.ships).length;
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(shipped ? 1 : 0);
