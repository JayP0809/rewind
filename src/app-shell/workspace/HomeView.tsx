"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import { plainIncidentTitle, transactionTypeLabel } from "@/rewind/plain/labels";
import { outcomeUnknown, type ApiFailure } from "@/rewind/remote/client";
import { PERMISSION } from "@/rewind/remote/rules";
import rc from "../recovery/RecoveryCenter.module.css";
import { Failure, Loading, useCatalog } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

export function HomeView() {
  const { client, name } = useWorkspace();
  const starter = useRemote(useCallback((signal: AbortSignal) => client.starterStatus(signal), [client]));
  const stock = useRemote(useCallback((signal: AbortSignal) => client.inventory({ size: 1 }, signal), [client]));

  return (
    <main className={ws.page}>
      <h1>
        {name}
        {starter.state === "ready" && starter.value.loadedAt ? (
          <span className={ws.tag} title={`Added ${fmtStamp(starter.value.loadedAt)}`}>
            Fictional starter data
          </span>
        ) : null}
      </h1>

      {stock.state === "loading" || starter.state === "loading" ? <Loading what="your workspace" /> : null}
      {stock.state === "failed" ? <Failure error={stock.error} onRetry={stock.reload} /> : null}
      {starter.state === "failed" ? <Failure error={starter.error} onRetry={starter.reload} /> : null}

      {stock.state === "ready" && starter.state === "ready" ? (
        stock.value.totalItems === 0 && !starter.value.loaded ? (
          <StarterOffer
            onDone={() => {
              starter.reload();
              stock.reload();
            }}
          />
        ) : (
          <Summary positions={stock.value.totalItems} />
        )
      ) : null}

      <p className={rc.muted}>
        Only in the demo: <Link className={ws.link} href="/app/world">Warehouse</Link>, <Link className={ws.link} href="/app/network">Network</Link>, <Link className={ws.link} href="/app/investigation">Investigation</Link>,{" "}
        <Link className={ws.link} href="/app/simulation">Simulation Lab</Link>
      </p>
    </main>
  );
}

function StarterOffer({ onDone }: { onDone: () => void }) {
  const { client, can } = useWorkspace();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const allowed = can(PERMISSION.setup);

  const add = async () => {
    dialog.current?.close();
    setBusy(true);
    setError(null);
    const result = await client.loadStarter();
    setBusy(false);
    if (result.ok) onDone();
    else setError(result.error);
  };

  return (
    <section className={rc.block} aria-labelledby="ws-empty">
      <h3 id="ws-empty">Your workspace is empty</h3>
      <p>Add a made-up company with stock history and one mistake to fix.</p>
      {allowed ? (
        <div className={rc.actions}>
          <button type="button" className={rc.primary} disabled={busy} onClick={() => dialog.current?.showModal()}>
            {busy ? "Adding starter data" : "Add fictional starter data"}
          </button>
          {busy ? <span className={rc.muted} role="status">This can take a minute.</span> : null}
        </div>
      ) : (
        <p className={rc.muted}>Only the owner of a personal workspace can add starter data.</p>
      )}
      {error ? <Failure error={error} write onRetry={outcomeUnknown(error) || error.kind === "refused" ? () => void add() : undefined} retryLabel="Send it again" /> : null}
      <dialog ref={dialog} className={rc.dialog} aria-labelledby="ws-confirm">
        <form method="dialog" onSubmit={(e) => e.preventDefault()}>
          <h2 id="ws-confirm">Add fictional starter data?</h2>
          <p>
            All figures are invented. It is added to this workspace only and is permanent: history cannot be edited or removed.
          </p>
          <div className={rc.actions}>
            <button type="button" className={rc.primary} onClick={() => void add()}>
              Add it
            </button>
            <button type="button" className={rc.ghost} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}

function Summary({ positions }: { positions: number }) {
  const { client } = useWorkspace();
  const catalog = useCatalog();
  const incidents = useRemote(useCallback((signal: AbortSignal) => client.incidents({ status: "open", size: 5 }, signal), [client]));
  const recent = useRemote(useCallback((signal: AbortSignal) => client.transactions({ size: 5 }, signal), [client]));
  const open = incidents.state === "ready" ? incidents.value.totalItems : 0;
  return (
    <>
      <section className={ws.focus} data-alert={open > 0} aria-labelledby="ws-inc">
        {incidents.state === "loading" ? <Loading what="incidents" /> : null}
        {incidents.state === "failed" ? <Failure error={incidents.error} onRetry={incidents.reload} /> : null}
        <h2 id="ws-inc">{incidents.state !== "ready" ? "Open problems" : open === 0 ? "No open problems" : open === 1 ? "1 open problem" : `${fmtUnits(open)} open problems`}</h2>
        {incidents.state === "ready" && incidents.value.items.length ? (
          <ul className={ws.problems}>
            {incidents.value.items.map((i) => (
              <li key={i.incidentRef}>
                <span>{plainIncidentTitle(i.title)}</span>
                <Link className={rc.primary} href={`/app/workspace/recovery?incident=${encodeURIComponent(i.incidentRef)}`}>
                  Review and fix
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <p className={ws.figures}>
        <Link className={ws.link} href="/app/workspace/stock">
          {fmtUnits(positions)} stock lines
        </Link>
        <Link className={ws.link} href="/app/workspace/transactions">
          {recent.state === "ready" ? fmtUnits(recent.value.totalItems) : "…"} entries
        </Link>
      </p>
      <details className={rc.block} data-fold open={recent.state === "failed" || undefined}>
        <summary>
          <h3>Latest entries</h3>
        </summary>
        {recent.state === "loading" ? <Loading what="entries" /> : null}
        {recent.state === "failed" ? <Failure error={recent.error} onRetry={recent.reload} /> : null}
        {recent.state === "ready" ? (
          <div className={ws.scroll}>
            <table className={ws.table}>
              <thead>
                <tr>
                  <th scope="col">Entry</th>
                  <th scope="col">What happened</th>
                  <th scope="col" className="optional">
                    Product
                  </th>
                  <th scope="col" data-num>
                    Units
                  </th>
                </tr>
              </thead>
              <tbody>
                {recent.value.items.map((t) => (
                  <tr key={t.transactionId}>
                    <td>
                      <Link href={`/app/workspace/transactions?txn=${encodeURIComponent(t.transactionId)}`}>{t.transactionId}</Link>
                    </td>
                    <td>
                      {transactionTypeLabel(t.type)}
                      <span className={ws.sub}>{fmtStamp(t.occurredAt)}</span>
                    </td>
                    <td className="optional">{catalog.productName(t.sku)}</td>
                    <td data-num>{fmtSigned(t.quantity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </details>
    </>
  );
}
