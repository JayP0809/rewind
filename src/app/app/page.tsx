import type { Metadata } from "next";
import { ModularOverview } from "@/views/modular-overview/ModularOverview";

export const metadata: Metadata = { title: "Overview | Rewind" };

export default function OverviewPage() {
  return <ModularOverview />;
}
