// Passes a signed-in request on to the Rewind Java server (see src/lib/auth/forward.ts).

import { AccessTokenError } from "@auth0/nextjs-auth0/errors";
import { NextRequest, NextResponse } from "next/server";
import { forwardToServer, type TokenResult } from "@/lib/auth/forward.ts";
import { personKey, serverAuth, type ServerAuth } from "@/lib/auth/server.ts";

export const dynamic = "force-dynamic";
/** A sleeping free server can take over a minute to answer. */
export const maxDuration = 180;

async function handle(request: NextRequest) {
  const auth = serverAuth();
  if (!auth) return new NextResponse(null, { status: 404 });
  // The library only needs the cookies, and fails on a request whose body has already been
  // read for forwarding, so it gets a copy without one.
  const caller = new NextRequest(request.url, { headers: request.headers });
  // Collects the cookie the library writes when it renews the token.
  const renewed = new NextResponse();
  const response = await forwardToServer(request, {
    apiUrl: auth.config.apiUrl,
    appBaseUrl: auth.config.appBaseUrl,
    currentPerson: async () => {
      const session = await auth.client.getSession(caller);
      return session ? personKey(session.user.sub) : null;
    },
    accessToken: () => accessToken(auth, caller, renewed),
  });
  for (const cookie of renewed.headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
  return response;
}

async function accessToken(auth: ServerAuth, request: NextRequest, renewed: NextResponse): Promise<TokenResult> {
  try {
    const { token } = await auth.client.getAccessToken(request, renewed);
    return { ok: true, token };
  } catch (error) {
    // "invalid_grant" is the provider saying the sign-in is over; anything else may be a passing fault.
    const ended =
      error instanceof AccessTokenError &&
      (error.code !== "failed_to_refresh_token" || (error.cause as { code?: string } | undefined)?.code === "invalid_grant");
    console.warn(`Could not get an access token: ${error instanceof AccessTokenError ? error.code : "unexpected error"}`);
    return { ok: false, reason: ended ? "signed-out" : "unavailable" };
  }
}

export const GET = handle;
export const POST = handle;
