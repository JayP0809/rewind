import type { Metadata } from "next";
import { TransactionExplorer } from "@/app-shell/transactions/TransactionExplorer";
import { SandboxBoundary } from "@/app-shell/simulation/SandboxBoundary";
import { parseSimContext, parseTransactionParams, type SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Transactions | Rewind" };

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const sim = parseSimContext(params);
  const { query, txn } = parseTransactionParams(params, sim.present);
  // A link from another workspace remounts with its own query; in-page changes only replace the URL.
  const page = <TransactionExplorer key={JSON.stringify([query, txn, sim.scenario])} initialQuery={query} initialTxn={txn} />;
  return sim.present ? <SandboxBoundary scenario={sim.scenario}>{page}</SandboxBoundary> : page;
}
