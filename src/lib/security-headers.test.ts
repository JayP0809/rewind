import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSecurityPolicy, securityHeaders } from "./security-headers.ts";

const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `))!.split(" ").slice(1);

test("a copy without sign-in may only talk to itself", () => {
  const policy = contentSecurityPolicy({ development: false });
  assert.deepEqual(directive(policy, "connect-src"), ["'self'", "data:", "blob:"]);
  assert.deepEqual(directive(policy, "frame-ancestors"), ["'none'"]);
  assert.deepEqual(directive(policy, "object-src"), ["'none'"]);
  assert.ok(!policy.includes("unsafe-eval"));
});

test("sign-in adds only the account picture: pages still talk to this site alone", () => {
  const policy = contentSecurityPolicy({ signIn: true, development: false });
  assert.deepEqual(directive(policy, "connect-src"), ["'self'", "data:", "blob:"]);
  assert.deepEqual(directive(policy, "script-src"), ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(directive(policy, "img-src"), ["'self'", "data:", "blob:", "https://lh3.googleusercontent.com"]);
  assert.deepEqual(directive(policy, "frame-src"), ["'self'"]);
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
