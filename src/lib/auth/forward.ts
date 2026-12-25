// The only path from the browser to the Rewind Java server. The browser holds an HttpOnly
// session cookie and no token; this adds the access token on the server and passes on a
// short, fixed list of things. The Java server still verifies every token and membership, so
// nothing here grants access: it only refuses requests that should never be made.
// Pure web Request and Response, so it can be tested without Next.js or Auth0.

import { PERSON_HEADER, safeReturnTo } from "../../rewind/account/identity.ts";

export type TokenResult = { ok: true; token: string } | { ok: false; reason: "signed-out" | "unavailable" };

export interface ForwardDeps {
  apiUrl: string;
  appBaseUrl: string;
  /** The person the session cookie belongs to, or null when there is none. */
  currentPerson: () => Promise<string | null>;
  accessToken: () => Promise<TokenResult>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The same limit the Java server applies (rewind.limits.max-request-bytes). */
export const MAX_BODY_BYTES = 16_384;
/** Long enough for a free server to wake and load the starter data. */
const TIMEOUT_MS = 150_000;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SEGMENT = "[A-Za-z0-9._~!*'()%-]+";
const PATH = new RegExp(`^/api/v1/(me|me/account|organizations/${UUID}(/${SEGMENT})+)$`, "i");

/** An encoded slash or dot could be read as a different path further on. */
export function allowedPath(pathname: string): boolean {
  return PATH.test(pathname) && !/%2f|%5c|%2e/i.test(pathname) && !pathname.split("/").some((s) => s === "." || s === "..");
}

export async function forwardToServer(request: Request, deps: ForwardDeps): Promise<Response> {
  const url = new URL(request.url);
  const stop = (status: number, code: string, message: string) => problem(url.pathname, status, code, message);

  if (request.method !== "GET" && request.method !== "POST") return stop(405, "METHOD_NOT_ALLOWED", "This request is not allowed.");
  if (!allowedPath(url.pathname)) return stop(404, "NOT_FOUND", "There is nothing at this address.");

  // Only this site's own pages may ask. A browser sets these two headers itself.
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin") return stop(403, "REQUEST_REFUSED", "This request did not come from Rewind.");
  if (request.method === "POST" && request.headers.get("Origin") !== deps.appBaseUrl) {
    return stop(403, "REQUEST_REFUSED", "This request did not come from Rewind.");
  }

  let body: ArrayBuffer | undefined;
  if (request.method === "POST") {
    if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return stop(413, "PAYLOAD_TOO_LARGE", "The request is too large.");
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > MAX_BODY_BYTES) return stop(413, "PAYLOAD_TOO_LARGE", "The request is too large.");
    if (bytes.byteLength > 0) {
      if (!/^application\/json\b/i.test(request.headers.get("Content-Type") ?? "")) return stop(415, "UNSUPPORTED_MEDIA_TYPE", "The request must be JSON.");
      body = bytes;
    }
  }

  const person = await deps.currentPerson();
  if (!person) return stop(401, "AUTHENTICATION_REQUIRED", "Sign in to use this.");
  if (request.headers.get(PERSON_HEADER) !== person) return stop(401, "SESSION_CHANGED", "Someone else is signed in now. Reload the page.");

  const token = await deps.accessToken();
  if (!token.ok) {
    return token.reason === "signed-out"
      ? stop(401, "AUTHENTICATION_REQUIRED", "Your sign-in ended. Sign in again.")
      : stop(502, "SERVER_UNREACHABLE", "The sign-in service could not be reached.");
  }

  // Cookies and everything else the browser sent stay here.
  const headers = new Headers({ Accept: "application/json", Authorization: `Bearer ${token.token}` });
  if (body) headers.set("Content-Type", "application/json");
  const key = request.headers.get("Idempotency-Key");
  if (key) headers.set("Idempotency-Key", key);

  let answer: Response;
  let payload: ArrayBuffer;
  try {
    answer = await (deps.fetchImpl ?? fetch)(deps.apiUrl + url.pathname + url.search, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    payload = await answer.arrayBuffer();
  } catch {
    return stop(502, "SERVER_UNREACHABLE", "The Rewind server could not be reached.");
  }
  // The Java server never sends a web page: one would be the host's own "waking up" or "unavailable" notice.
  const page = /^text\/html\b/i.test(answer.headers.get("Content-Type") ?? "");
  if (page || answer.status < 200 || (answer.status >= 300 && answer.status < 400)) return stop(502, "SERVER_UNREACHABLE", "The Rewind server could not be reached.");

  const out = new Headers({ "Cache-Control": "no-store" });
  for (const name of ["Content-Type", "Retry-After"]) {
    const value = answer.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(answer.status === 204 ? null : payload, { status: answer.status, headers: out });
}

/** The same shape the Java server uses for errors, so the app reads both alike. */
export function problem(path: string, status: number, code: string, message: string): Response {
  return Response.json(
    { status, code, message, path, timestamp: new Date().toISOString(), fieldErrors: [], details: {} },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * What the sign-in routes may be asked. The Auth0 library passes query parameters on to the
 * provider, so only the ones Rewind itself uses get through. Returns null when the request
 * should not be handled at all.
 */
export function signInRouteUrl(url: URL, appBaseUrl: string): URL | null {
  const clean = new URL(url.pathname, url);
  switch (url.pathname) {
    case "/auth/login":
      clean.searchParams.set("returnTo", safeReturnTo(url.searchParams.get("returnTo")));
      return clean;
    case "/auth/logout":
      clean.searchParams.set("returnTo", `${appBaseUrl}/app`);
      return clean;
    case "/auth/callback":
      return url;
    default:
      return null;
  }
}
