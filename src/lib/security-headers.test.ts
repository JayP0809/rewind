import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSecurityPolicy, securityHeaders } from "./security-headers.ts";

const key = `pk_test_${Buffer.from("example-app.clerk.accounts.dev$").toString("base64")}`;
const signedIn = { publishableKey: key, apiUrl: "https://api.rewind.example", development: false };
const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `))!.split(" ").slice(1);

test("a copy without sign-in may only talk to itself", () => {
  const policy = contentSecurityPolicy({ development: false });
  assert.deepEqual(directive(policy, "connect-src"), ["'self'", "data:", "blob:"]);
  assert.deepEqual(directive(policy, "frame-ancestors"), ["'none'"]);
  assert.deepEqual(directive(policy, "object-src"), ["'none'"]);
  assert.ok(!policy.includes("clerk"));
  assert.ok(!policy.includes("unsafe-eval"));
});

test("with sign-in, exactly the provider and the Rewind server are added", () => {
  const policy = contentSecurityPolicy(signedIn);
  assert.ok(directive(policy, "connect-src").includes("https://example-app.clerk.accounts.dev"));
  assert.ok(directive(policy, "connect-src").includes("https://api.rewind.example"));
  assert.ok(directive(policy, "script-src").includes("https://example-app.clerk.accounts.dev"));
  assert.ok(!directive(policy, "script-src").includes("https://api.rewind.example"));
  assert.ok(!directive(policy, "connect-src").includes("*"));
});

test("a secret key or a malformed key adds no provider", () => {
  for (const publishableKey of ["sk_test_abcdefghijkl", `pk_test_${Buffer.from("evil.example; script-src *$").toString("base64")}`]) {
    const policy = contentSecurityPolicy({ ...signedIn, publishableKey });
    assert.ok(!policy.includes("clerk") && !policy.includes("evil"), publishableKey);
  }
});

test("eval and sockets are for the development server only; strict transport for production only", () => {
  const dev = securityHeaders({ development: true });
  const prod = securityHeaders({ development: false });
  const value = (headers: { key: string; value: string }[], name: string) => headers.find((h) => h.key === name)?.value;
  assert.ok(value(dev, "Content-Security-Policy")!.includes("'unsafe-eval'"));
  assert.ok(!value(prod, "Content-Security-Policy")!.includes("'unsafe-eval'"));
  assert.equal(value(dev, "Strict-Transport-Security"), undefined);
  assert.ok(value(prod, "Strict-Transport-Security"));
  assert.equal(value(prod, "X-Content-Type-Options"), "nosniff");
  assert.equal(value(prod, "X-Frame-Options"), "DENY");
});

test("only a development server may be framed, and only by itself", () => {
  const dev = securityHeaders({ development: true });
  const prod = securityHeaders({ development: false });
  const v = (h: typeof dev, k: string) => h.find((x) => x.key === k)!.value;
  assert.deepEqual(directive(v(dev, "Content-Security-Policy"), "frame-ancestors"), ["'self'"]);
  assert.equal(v(dev, "X-Frame-Options"), "SAMEORIGIN");
  assert.deepEqual(directive(v(prod, "Content-Security-Policy"), "frame-ancestors"), ["'none'"]);
  assert.equal(v(prod, "X-Frame-Options"), "DENY");
});
