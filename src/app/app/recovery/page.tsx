import type { Metadata } from "next";
import { RecoveryCenter } from "@/app-shell/recovery/RecoveryCenter";
import { SandboxBoundary } from "@/app-shell/simulation/SandboxBoundary";
import { parseRecoveryParams, parseSimContext, type SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Recovery Center | Rewind" };

export default async function RecoveryPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const sim = parseSimContext(params);
  const { incident, compensation } = parseRecoveryParams(params, sim.present);
  // A link from another workspace remounts with its own selection; in-page changes only replace the URL.
  const page = <RecoveryCenter key={`${incident}-${compensation}-${sim.scenario}`} initialIncident={incident} initialCompensation={compensation} />;
  return sim.present ? <SandboxBoundary scenario={sim.scenario}>{page}</SandboxBoundary> : page;
}
