"use client";

import dynamic from "next/dynamic";
import { useMemo } from "react";
import { readAccountConfig } from "@/rewind/account/config";
import { GuestAccount } from "./GuestAccount";

// The identity provider is loaded only in the browser and only when sign-in is configured, so a
// copy of Rewind without sign-in (and every guest) never downloads or depends on it.
const ClerkAccount = dynamic(() => import("./ClerkAccount"), { ssr: false, loading: () => null });

/** NEXT_PUBLIC values must be written out literally for the build to inline them. */
const readConfig = () => readAccountConfig({ publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, apiUrl: process.env.NEXT_PUBLIC_REWIND_API_URL });

/** True when this copy of Rewind has sign-in, and so a workspace to switch to. */
export const signInConfigured = () => readConfig().signInAvailable;

export function AccountControl() {
  const config = useMemo(() => readConfig(), []);
  return config.signInAvailable ? <ClerkAccount config={config} /> : <GuestAccount config={config} />;
}
