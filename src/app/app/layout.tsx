import type { Metadata } from "next";
import { AppShell } from "@/app-shell/AppShell";
import { appFontVars } from "../app-fonts";

export const metadata: Metadata = {
  title: "Rewind",
  robots: { index: false, follow: false },
};

// The application itself, public in every build: the guest demo needs no account,
// and the signed-in pages are protected by the server. Only design experiments stay gated.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={appFontVars}>
      <AppShell>{children}</AppShell>
    </div>
  );
}
