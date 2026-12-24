import type { Metadata } from "next";
import { SimulationLab } from "@/app-shell/simulation/SimulationLab";
import { isScenarioId } from "@/rewind/simulation/sandbox";
import type { SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Simulation Lab | Rewind" };

export default async function SimulationPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const scenario = typeof p.scenario === "string" && isScenarioId(p.scenario) ? p.scenario : null;
  return <SimulationLab key={scenario ?? "none"} requested={scenario} />;
}
