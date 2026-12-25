// Sign-in, sign-out and the provider's return address. Nothing else passes through here, so
// no other page of Rewind, and no guest, ever depends on the sign-in provider.

import { NextRequest, NextResponse } from "next/server";
import { signInRouteUrl } from "@/lib/auth/forward.ts";
import { serverAuth } from "@/lib/auth/server.ts";

export async function proxy(request: NextRequest) {
  const auth = serverAuth();
  if (!auth) return NextResponse.next(); // no sign-in here: these addresses do not exist
  // Another site must not be able to sign someone out.
  if (request.nextUrl.pathname === "/auth/logout" && request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return NextResponse.redirect(new URL("/app", auth.config.appBaseUrl));
  }
  const url = signInRouteUrl(request.nextUrl, auth.config.appBaseUrl);
  if (!url) return NextResponse.next();
  return auth.client.middleware(new NextRequest(url, { headers: request.headers, method: request.method }));
}

export const config = { matcher: ["/auth/login", "/auth/logout", "/auth/callback"] };
