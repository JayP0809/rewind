// Sign-in configuration, read from public build-time settings. Pure so it can be tested; the
// component passes the two NEXT_PUBLIC values in. Nothing here is secret: a Clerk publishable
// key and the address of the Rewind server are meant to ship to the browser. A secret key
// (sk_...) must never be placed in a NEXT_PUBLIC variable, so one is refused outright.

export interface AccountConfig {
  /** Both pieces are present and valid: sign-in can be offered. */
  signInAvailable: boolean;
  publishableKey: string | null;
  /** Origin of the Rewind server, without a trailing slash. */
  apiBaseUrl: string | null;
  /** Plain reasons sign-in is not offered; empty when available. */
  problems: readonly ConfigProblem[];
}

export type ConfigProblem = "no-publishable-key" | "invalid-publishable-key" | "secret-key-refused" | "no-api-url" | "invalid-api-url";

/** Where a person lands after signing out: the guest demo, never Clerk's default of the site root. */
export const AFTER_SIGN_OUT_PATH = "/app";

const PUBLISHABLE = /^pk_(test|live)_[A-Za-z0-9+/=_-]{8,}$/;

export function readAccountConfig(env: { publishableKey?: string; apiUrl?: string }): AccountConfig {
  const problems: ConfigProblem[] = [];
  const rawKey = (env.publishableKey ?? "").trim();
  let publishableKey: string | null = null;
  if (!rawKey) problems.push("no-publishable-key");
  else if (/^sk_/i.test(rawKey)) problems.push("secret-key-refused");
  else if (!PUBLISHABLE.test(rawKey)) problems.push("invalid-publishable-key");
  else publishableKey = rawKey;

  const rawApi = (env.apiUrl ?? "").trim();
  let apiBaseUrl: string | null = null;
  if (!rawApi) problems.push("no-api-url");
  else {
    const origin = parseOrigin(rawApi);
    if (origin) apiBaseUrl = origin;
    else problems.push("invalid-api-url");
  }
  return { signInAvailable: problems.length === 0, publishableKey, apiBaseUrl, problems };
}

/** An exact origin: https anywhere, http only on this machine; no credentials, path, query or fragment. */
function parseOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
  return url.origin;
}
