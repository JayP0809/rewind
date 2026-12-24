import type { Metadata } from "next";
import { GuidedLoader } from "@/views/guided-investigation/Loader";

export const metadata: Metadata = { title: "Guided investigation | Rewind" };

// The walkthrough keeps its own scenario state (see ARCHITECTURE.md): replaying
// it never resets or changes the shared workspace session.
export default function GuidePage() {
  return <GuidedLoader />;
}
