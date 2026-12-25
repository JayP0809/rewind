// The Auth0 client, for server code only (the proxy and the two API routes). It exists only
// when every setting is present; otherwise those routes behave as if sign-in did not exist.

import { createHash } from "node:crypto";
import { Auth0Client } from "@auth0/nextjs-auth0/server";
import { NextResponse } from "next/server";
import { readServerAuthConfig, type ServerAuthConfig } from "./config.ts";

export interface ServerAuth {
  config: ServerAuthConfig;
  client: Auth0Client;
}

let cached: ServerAuth | null | undefined;

export function serverAuth(): ServerAuth | null {
  if (cached === undefined) cached = create();
  return cached;
}

function create(): ServerAuth | null {
  const { config, problems } = readServerAuthConfig(process.env);
  if (problems.length) console.warn(`Sign-in is off. Missing or invalid settings: ${problems.join(", ")}`);
  if (!config) return null;
  const secure = config.appBaseUrl.startsWith("https://");
  const client = new Auth0Client({
    domain: config.domain,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    secret: config.secret,
    appBaseUrl: config.appBaseUrl,
    authorizationParameters: {
      audience: config.audience,
      // offline_access gives a refresh token, so short-lived access tokens can be renewed on the server.
      scope: "openid profile email offline_access",
      connection: "google-oauth2",
    },
    signInReturnToPath: "/app",
    session: { cookie: { secure, sameSite: "lax" } },
    transactionCookie: { secure, sameSite: "lax" },
    // No route hands a token to the browser.
    enableAccessTokenEndpoint: false,
    enableConnectAccountEndpoint: false,
    enableTelemetry: false,
    // Renew a token that would expire while the request is under way.
    tokenRefreshBuffer: 60,
    async onCallback(error, context) {
      if (error) {
        console.warn(`Sign-in did not complete: ${error.code}`);
        return NextResponse.redirect(new URL("/app?signin=failed", config.appBaseUrl));
      }
      return NextResponse.redirect(new URL(context.returnTo || "/app", config.appBaseUrl));
    },
  });
  return { config, client };
}

/** A stable key for a person that is not the provider's own identifier. */
export function personKey(subject: string): string {
  return createHash("sha256").update(subject).digest("base64url");
}
