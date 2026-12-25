// Server-side sign-in settings. Pure, so it can be tested: it reads only what it is given.
// Every value stays on the server; none is a NEXT_PUBLIC variable. Sign-in is offered only
// when all of them are present and valid, and a half-configured copy behaves like a guest one.

export interface ServerAuthConfig {
  domain: string;
  clientId: string;
  clientSecret: string;
  /** Encrypts the session cookie. */
  secret: string;
  /** The origin this site is served from. */
  appBaseUrl: string;
  /** The identifier of the Rewind API, which every access token must name. */
  audience: string;
  /** Origin of the Rewind Java server. */
  apiUrl: string;
}

const RULES: Record<keyof ServerAuthConfig, { name: string; valid: (value: string) => boolean }> = {
  domain: { name: "AUTH0_DOMAIN", valid: (v) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v) },
  clientId: { name: "AUTH0_CLIENT_ID", valid: (v) => /^[A-Za-z0-9_-]{8,128}$/.test(v) },
  clientSecret: { name: "AUTH0_CLIENT_SECRET", valid: (v) => /^\S{16,}$/.test(v) },
  secret: { name: "AUTH0_SECRET", valid: (v) => /^\S{32,}$/.test(v) },
  appBaseUrl: { name: "APP_BASE_URL", valid: (v) => isOrigin(v) },
  audience: { name: "AUTH0_AUDIENCE", valid: (v) => /^https:\/\/\S{1,290}$/.test(v) },
  apiUrl: { name: "REWIND_API_URL", valid: (v) => isOrigin(v) },
};

/** An exact origin: https anywhere, http only on this machine; no credentials, path, query or fragment. */
function isOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return false;
  return !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
}

/**
 * `problems` names the settings that are missing or unusable, never their values. It is empty
 * when none is set at all, which is simply a copy without sign-in.
 */
export function readServerAuthConfig(env: Record<string, string | undefined>): { config: ServerAuthConfig | null; problems: string[] } {
  const config = {} as ServerAuthConfig;
  const problems: string[] = [];
  let present = 0;
  for (const [key, rule] of Object.entries(RULES) as [keyof ServerAuthConfig, (typeof RULES)[keyof ServerAuthConfig]][]) {
    const value = (env[rule.name] ?? "").trim();
    if (value) present += 1;
    if (value && rule.valid(value)) config[key] = key === "appBaseUrl" || key === "apiUrl" ? new URL(value).origin : value;
    else problems.push(rule.name);
  }
  if (present === 0) return { config: null, problems: [] };
  return { config: problems.length ? null : config, problems };
}
