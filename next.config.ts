import type { NextConfig } from "next";
import { readServerAuthConfig } from "./src/lib/auth/config.ts";
import { securityHeaders } from "./src/lib/security-headers.ts";

// The browser is told only whether sign-in exists. The settings behind it stay on the server.
const signIn = readServerAuthConfig(process.env).config !== null;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: { REWIND_SIGN_IN: signIn ? "on" : "" },
  async headers() {
    return [
      {
        // In development the headers must stay off /_next: on the hot-reload connection they make
        // the page reload without end. A production build has no such connection.
        source: process.env.NODE_ENV === "production" ? "/:path*" : "/((?!_next/).*)",
        headers: securityHeaders({ signIn, development: process.env.NODE_ENV !== "production" }),
      },
    ];
  },
};

export default nextConfig;
