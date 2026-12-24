// Looks for secrets that were committed: in the tracked files and in the whole Git history.
// Also checks that the passwords in the local, git-ignored environment files never appear in
// either. It reports where, and never prints a value. Exit code 1 means something was found.
//
//   npm run scan:secrets
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const PATTERNS = [
  ["identity provider secret key", /\bsk_(?:test|live)_[A-Za-z0-9]{24,}/],
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["webhook signing secret", /\bwhsec_[A-Za-z0-9+/=]{24,}/],
  ["signed token", /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{40,}/],
  ["database address with a password", /\bpostgres(?:ql)?:\/\/[^\s:/@'"$<{]+:[^\s@'"$<{]{6,}@(?!localhost|127\.0\.0\.1|db[:/])/],
];

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
const findings = [];

const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
for (const file of tracked) {
  if (/(^|\/)\.env(\.[^/]*)?$/.test(file) && !file.endsWith(".env.example")) findings.push(`${file}: an environment file is tracked`);
}

// Every line ever added, with the commit and file it was added in.
const added = [];
let commit = "";
let file = "";
for (const line of git("log", "--all", "-p", "--no-color", "--no-textconv", "--unified=0", "--format=commit %h").split("\n")) {
  if (line.startsWith("commit ")) commit = line.slice(7);
  else if (line.startsWith("+++ ")) file = line.slice(6);
  else if (line.startsWith("+")) added.push([`${commit} ${file}`, line]);
}
// And what is in the tracked files now, including changes not yet committed.
for (const name of tracked) {
  if (!existsSync(name)) continue;
  const text = readFileSync(name, "utf8");
  if (text.includes("\0")) continue;
  text.split("\n").forEach((line, i) => added.push([`${name}:${i + 1}`, line]));
}

const local = [];
for (const envFile of ["backend/.env", ".env.local", ".env"]) {
  if (!existsSync(envFile)) continue;
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN)[A-Z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line);
    if (match && match[2].length >= 8 && !/^choose-/.test(match[2])) local.push([match[1], match[2], envFile]);
  }
}

for (const [where, line] of added) {
  for (const [name, pattern] of PATTERNS) if (pattern.test(line)) findings.push(`${where}: ${name}`);
  for (const [variable, value, envFile] of local) if (line.includes(value)) findings.push(`${where}: the value of ${variable} from ${envFile}`);
}

const unique = [...new Set(findings)];
console.log(`Scanned ${tracked.length} tracked files and the full history; checked ${local.length} local secret value(s).`);
if (unique.length) {
  console.error(`Found ${unique.length}:\n  ${unique.join("\n  ")}`);
  process.exit(1);
}
console.log("No secrets found.");
