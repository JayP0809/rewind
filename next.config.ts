import type { NextConfig } from "next";
import { securityHeaders } from "./src/lib/security-headers.ts";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        // In development the headers must stay off /_next: on the hot-reload connection they make
        // the page reload without end. A production build has no such connection.
        source: process.env.NODE_ENV === "production" ? "/:path*" : "/((?!_next/).*)",
        headers: securityHeaders({
          publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
          apiUrl: process.env.NEXT_PUBLIC_REWIND_API_URL,
          development: process.env.NODE_ENV !== "production",
        }),
      },
    ];
  },
};

export default nextConfig;
