"use client";

import dynamic from "next/dynamic";
import { useMemo } from "react";
import { readAccountConfig } from "@/rewind/account/config";
import { GuestAccount } from "./GuestAccount";

// The signed-in part is loaded only in the browser and only when sign-in is configured, so a
// copy of Rewind without sign-in (and every guest of one) never asks who is signed in.
const SessionAccount = dynamic(() => import("./SessionAccount"), { ssr: false, loading: () => null });

/** Written out literally so the build can inline it (see next.config.ts). */
const readConfig = () => readAccountConfig(process.env.REWIND_SIGN_IN);

/** True when this copy of Rewind has sign-in, and so a workspace to switch to. */
export const signInConfigured = () => readConfig().signInAvailable;

export function AccountControl() {
  const config = useMemo(() => readConfig(), []);
  return config.signInAvailable ? <SessionAccount config={config} /> : <GuestAccount config={config} />;
}
