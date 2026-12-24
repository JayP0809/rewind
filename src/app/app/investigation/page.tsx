import type { Metadata } from "next";
import { AdaptiveCanvas } from "@/views/adaptive-canvas/AdaptiveCanvas";
import { parseInvestigationParams, type SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Investigation | Rewind" };

export default async function InvestigationPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { incident, mode, txn } = parseInvestigationParams(await searchParams);
  return <AdaptiveCanvas key={`${incident}-${mode}-${txn}`} initialIncident={incident} initialMode={mode} initialTxn={txn} />;
}
