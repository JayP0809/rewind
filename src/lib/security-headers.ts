// The response headers of the Rewind frontend, as a pure function so they can be
// tested. The content policy lets a page talk only to this site: sign-in is a full page visit
// to the provider, and requests to the Rewind server go through this site. Inline scripts stay
// allowed: Next.js needs them without per-request nonces, so this policy limits where the page
// may connect, load from and be framed, not injected inline script.

export interface HeaderEnv {
  /** Sign-in is configured, so a signed-in person's picture may be shown. */
  signIn?: boolean;
  /** The development server needs eval and a hot-reload socket; a production build gets neither. */
  development: boolean;
}

/** Where Google keeps account pictures. */
const PICTURES = "https://lh3.googleusercontent.com";

export function contentSecurityPolicy(env: HeaderEnv): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(env.development ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...(env.signIn ? [PICTURES] : [])],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", "data:", "blob:", ...(env.development ? ["ws:"] : [])],
    "worker-src": ["'self'", "blob:"],
    "frame-src": ["'self'"],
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
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ...(env.development ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000" }]),
  ];
}
