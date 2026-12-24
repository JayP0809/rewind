import type { Metadata } from "next";
import { TimeMachine } from "@/app-shell/time-machine/TimeMachine";
import { SandboxBoundary } from "@/app-shell/simulation/SandboxBoundary";
import { parseSimContext, parseTimeMachineParams, type SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Time Machine | Rewind" };

export default async function TimeMachinePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const raw = await searchParams;
  const sim = parseSimContext(raw);
  const params = parseTimeMachineParams(raw, sim.present);
  // A link from another workspace remounts with its own state; in-page changes only replace the URL.
  const page = <TimeMachine key={JSON.stringify([params, sim.scenario])} initial={params} />;
  return sim.present ? <SandboxBoundary scenario={sim.scenario}>{page}</SandboxBoundary> : page;
}
