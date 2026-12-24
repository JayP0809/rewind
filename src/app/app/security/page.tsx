import type { Metadata } from "next";
import { GuestSecurity } from "@/app-shell/security/GuestSecurity";

export const metadata: Metadata = { title: "Security | Rewind" };

export default function Page() {
  return <GuestSecurity />;
}
