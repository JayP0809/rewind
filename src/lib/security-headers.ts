// The response headers of the Rewind frontend, as a pure function so they can be
// tested. The content policy lists only this site, and, when sign-in is configured, the identity
// provider (the sources Clerk documents) and the Rewind server. Inline scripts stay allowed:
// Next.js needs them without per-request nonces, so this policy limits where the page may
// connect, load from and be framed, not injected inline script.

import { readAccountConfig } from "../rewind/account/config.ts";

export interface HeaderEnv {
  publishableKey?: string;
  apiUrl?: string;
  /** The development server needs eval and a hot-reload socket; a production build gets neither. */
  development: boolean;
}

/** The identity provider's host, which its publishable key carries in base64 (ending with "$"). */
function providerHost(publishableKey: string): string | null {
  try {
    const host = atob(publishableKey.replace(/^pk_(test|live)_/, "")).replace(/\$$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) ? `https://${host}` : null;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(env: HeaderEnv): string {
  const config = readAccountConfig({ publishableKey: env.publishableKey, apiUrl: env.apiUrl });
  const provider = config.signInAvailable ? providerHost(config.publishableKey!) : null;
  // Clerk's script, API, bot protection and avatars, only when sign-in can be offered at all.
  const clerk = provider
    ? {
        script: [provider, "https://challenges.cloudflare.com", "https://*.protect.clerk.com"],
        connect: [provider, "https://*.protect.clerk.com:*"],
        frame: ["https://challenges.cloudflare.com", "https://*.protect.clerk.com"],
        image: ["https://img.clerk.com"],
      }
    : { script: [], connect: [], frame: [], image: [] };
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(env.development ? ["'unsafe-eval'"] : []), ...clerk.script],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...clerk.image],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", "data:", "blob:", ...(config.apiBaseUrl ? [config.apiBaseUrl] : []), ...clerk.connect, ...(env.development ? ["ws:"] : [])],
    "worker-src": ["'self'", "blob:"],
    "frame-src": ["'self'", ...clerk.frame],
    // Same-origin framing is allowed in development only. A production build is never framed.
    "frame-ancestors": [env.development ? "'self'" : "'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "object-src": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}

export function securityHeaders(env: HeaderEnv): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: env.development ? "SAMEORIGIN" : "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
    // Sign-in may open the provider in a window that must be able to report back.
    { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
    ...(env.development ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000" }]),
  ];
}
