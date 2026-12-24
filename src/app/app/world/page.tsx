import type { Metadata } from "next";
import { WorldWorkspace } from "@/app-shell/WorldWorkspace";
import { SandboxBoundary } from "@/app-shell/simulation/SandboxBoundary";
import { parseSimContext, parseWorldHistory, parseWorldObject, parseWorldParams, type SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Operations World | Rewind" };

export default async function WorldPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const sim = parseSimContext(params);
  const { view, zone } = parseWorldParams(params);
  const page = <WorldWorkspace view={view} zone={zone} object={parseWorldObject(params)} at={parseWorldHistory(params, sim.present)} />;
  return sim.present ? <SandboxBoundary scenario={sim.scenario}>{page}</SandboxBoundary> : page;
}
