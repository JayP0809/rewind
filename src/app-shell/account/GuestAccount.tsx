"use client";

import { AccountPanel } from "./AccountPanel";
import { INITIAL_ACCOUNT } from "@/rewind/account/state";
import type { AccountConfig } from "@/rewind/account/config";

/** Sign-in is not set up: the control only explains the demo. Nothing asks who is signed in. */
export function GuestAccount({ config }: { config: AccountConfig }) {
  return <AccountPanel state={INITIAL_ACCOUNT} config={config} />;
}
