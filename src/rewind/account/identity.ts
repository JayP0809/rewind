// What the browser may know about who is signed in. The sign-in itself lives in an encrypted
// HttpOnly cookie that no script can read, so this module never sees a token: it asks this
// site who the cookie belongs to and sends that back with each request, so the server can
// refuse a request made for a person who is no longer the one signed in.

/** Sent with every request for account data. A custom header also keeps other sites from making the request. */
export const PERSON_HEADER = "X-Rewind-Person";
export const SESSION_PATH = "/api/session";
export const SIGN_OUT_PATH = "/auth/logout";

export type SignedInView =
  | { signedIn: false }
  | {
      signedIn: true;
      /** An opaque key for the person, stable across sessions. It is not the provider's identifier. */
      person: string;
      name: string | null;
      email: string | null;
      picture: string | null;
    };

/** Pages a sign-in may come back to: the application's own, with nothing after the path. */
const RETURN_TO = /^\/app(\/[a-z-]+)*$/;

export function safeReturnTo(path: string | null | undefined): string {
  return path && RETURN_TO.test(path) ? path : "/app";
}

export function signInPath(returnTo: string): string {
  return `/auth/login?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

export function parseSignedIn(value: unknown): SignedInView | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.signedIn === false) return { signedIn: false };
  if (v.signedIn !== true || typeof v.person !== "string" || !v.person) return null;
  const text = (x: unknown) => (typeof x === "string" && x ? x : null);
  return { signedIn: true, person: v.person, name: text(v.name), email: text(v.email), picture: text(v.picture) };
}

/** Null means the answer is not known (offline, or something unexpected), which is not the same as signed out. */
export async function fetchSignedIn(fetchImpl: typeof fetch = fetch): Promise<SignedInView | null> {
  try {
    const response = await fetchImpl(SESSION_PATH, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    return response.ok ? parseSignedIn(await response.json()) : null;
  } catch {
    return null;
  }
}
