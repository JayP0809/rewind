"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import { transactionTypeLabel } from "@/rewind/plain/labels";
import { PERMISSION, ID_PATTERN } from "@/rewind/remote/rules";
import { TRANSACTION_TYPES, type TransactionType } from "@/rewind/remote/schemas";
import { Icon } from "@/views/shared/Icon";
import { Popover } from "@/views/shared/Popover";
import rc from "../recovery/RecoveryCenter.module.css";
import tx from "../transactions/TransactionExplorer.module.css";
import { Failure, Loading, Pager, ScopeFields, Select, Units, useCatalog, type Catalog } from "./parts";
import { RecordMovement } from "./RecordMovement";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

type Panel = { kind: "none" } | { kind: "entry"; id: string } | { kind: "record" };

export function TransactionsView() {
  const { client, can } = useWorkspace();
  const catalog = useCatalog();
  const params = useSearchParams();
  const [scope, setScope] = useState(() => ({ facility: params.get("facility") ?? "", zone: params.get("zone") ?? "", sku: params.get("sku") ?? "" }));
  const [type, setType] = useState("");
  const [order, setOrder] = useState<"newest" | "oldest">("newest");
  const [documentDraft, setDocumentDraft] = useState("");
  const [documentRef, setDocumentRef] = useState("");
  const [badDocument, setBadDocument] = useState(false);
  // Paging stays on the history as it was on the first page, so new entries do not shift rows.
  const [at, setAt] = useState<{ page: number; through?: number }>({ page: 0 });
  const [panel, setPanel] = useState<Panel>(() => (params.get("txn") ? { kind: "entry", id: params.get("txn")! } : { kind: "none" }));

  const list = useRemote(
    useCallback(
      (signal: AbortSignal) =>
        client.transactions(
          { ...scope, type: (type || undefined) as TransactionType | undefined, documentRef, order, page: at.page, size: 25, throughSequence: at.through },
          signal,
        ),
      [client, scope, type, documentRef, order, at],
    ),
  );
  const restart = () => setAt({ page: 0 });
  const canRecord = can(PERMISSION.operate);

  return (
    <main className={tx.root} data-inspecting={panel.kind !== "none"}>
      <section className={tx.ledger} aria-labelledby="ws-txn">
        <div className={tx.head}>
          <div className={tx.titleRow}>
            <h1 id="ws-txn">Transactions</h1>
            <p className={tx.count} role="status" aria-live="polite">
              {list.state === "ready" ? `${fmtUnits(list.value.totalItems)} entries` : ""}
            </p>
            <div className={ws.tools}>
              <Popover label="Filters" count={[scope.facility, scope.zone, scope.sku, type, documentRef].filter(Boolean).length}>
              <form
                className={tx.filters}
                role="search"
                aria-label="Filter transactions"
                onSubmit={(e) => {
                  e.preventDefault();
                  const wanted = documentDraft.trim();
                  const usable = wanted === "" || ID_PATTERN.test(wanted);
                  setBadDocument(!usable);
                  if (!usable) return;
                  setDocumentRef(wanted);
                  restart();
                }}
              >
                <ScopeFields
                  catalog={catalog}
                  value={scope}
                  onChange={(next) => {
                    setScope(next);
                    restart();
                  }}
                />
                <Select
                  label="Type"
                  value={type}
                  onChange={(v) => {
                    setType(v);
                    restart();
                  }}
                >
                  <option value="">All types</option>
                  {TRANSACTION_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {transactionTypeLabel(t)}
                    </option>
                  ))}
                </Select>
                <label className={tx.field}>
                  <span>Document</span>
                  <input className={ws.input} maxLength={64} value={documentDraft} placeholder="Exact reference" onChange={(e) => setDocumentDraft(e.target.value)} />
                </label>
                <Select
                  label="Sort"
                  value={order}
                  onChange={(v) => {
                    setOrder(v as "newest" | "oldest");
                    restart();
                  }}
                >
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </Select>
                <button type="submit" className={tx.clear}>
                  Find document
                </button>
                <button type="button" className={tx.clear} onClick={() => (at.through === undefined && at.page === 0 ? list.reload() : restart())}>
                  Refresh the list
                </button>
              </form>
              {badDocument ? (
                <p className={rc.unavailable} role="alert">
                  A document reference uses letters, numbers and hyphens, such as PO-5012. The list was not changed.
                </p>
              ) : null}
              </Popover>
              {canRecord ? (
                <button type="button" className={rc.primary} onClick={() => setPanel({ kind: "record" })}>
                  Record a movement
                </button>
              ) : null}
            </div>
          </div>
          {canRecord ? null : <p className={rc.muted}>Your role can read the history but not add to it.</p>}
        </div>

        <div className={tx.tableWrap}>
          {list.state === "loading" ? <div className={tx.empty}><Loading what="entries" /></div> : null}
          {list.state === "failed" ? <div className={tx.empty}><Failure error={list.error} onRetry={list.reload} /></div> : null}
          {list.state === "ready" && !list.value.items.length ? (
            <div className={tx.empty}>
              <p>No entries match.</p>
            </div>
          ) : null}
          {list.state === "ready" && list.value.items.length ? (
            <table className={tx.table}>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Product</th>
                  <th scope="col">Where</th>
                  <th scope="col" className={tx.num}>
                    Units
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.value.items.map((t) => (
                  <tr key={t.transactionId} aria-selected={panel.kind === "entry" && panel.id === t.transactionId} onClick={() => setPanel({ kind: "entry", id: t.transactionId })}>
                    <td className={ws.when}>{fmtStamp(t.occurredAt)}</td>
                    <td>
                      <button type="button" className={tx.rowBtn} data-hint={t.transactionId} aria-label={`${catalog.productName(t.sku)}, entry ${t.transactionId}`}>
                        {catalog.productName(t.sku)}
                      </button>
                      <span className={ws.sub}>
                        {transactionTypeLabel(t.type)}
                        {t.documentRef ? ` · ${t.documentRef}` : ""}
                      </span>
                    </td>
                    <td>
                      {catalog.facilityName(t.facility)}
                      <span className={ws.sub}>{catalog.areaName(t.facility, t.zone)}</span>
                    </td>
                    <td className={tx.num}>{fmtSigned(t.quantity)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
        {list.state === "ready" ? (
          <Pager page={list.value.page} totalPages={list.value.totalPages} totalItems={list.value.totalItems} onPage={(page) => setAt({ page, through: list.value.throughSequence })} />
        ) : null}
      </section>

      {panel.kind === "none" ? null : (
        <aside className={tx.inspector} aria-label="Selected entry">
          {panel.kind === "record" ? (
            <RecordMovement catalog={catalog} onRecorded={restart} onClose={() => setPanel({ kind: "none" })} />
          ) : (
            <Entry key={panel.id} id={panel.id} catalog={catalog} onSelect={(id) => setPanel({ kind: "entry", id })} onClose={() => setPanel({ kind: "none" })} />
          )}
        </aside>
      )}
    </main>
  );
}

function Entry({ id, catalog, onSelect, onClose }: { id: string; catalog: Catalog; onSelect: (id: string) => void; onClose: () => void }) {
  const { client } = useWorkspace();
  const detail = useRemote(useCallback((signal: AbortSignal) => client.transaction(id, signal), [client, id]));
  const t = detail.state === "ready" ? detail.value.transaction : null;
  return (
    <>
      <div className={tx.inspHead}>
        <h2 className={tx.inspTitle}>{t ? catalog.productName(t.sku) : id}</h2>
        <button type="button" className={rc.ghost} onClick={onClose}>
          Close
        </button>
      </div>
      {detail.state === "loading" ? <Loading what="the entry" /> : null}
      {detail.state === "failed" ? <Failure error={detail.error} onRetry={detail.reload} /> : null}
      {detail.state === "ready" && t ? (
        <>
          <p className={tx.inspSub}>
            {transactionTypeLabel(t.type)} of {fmtSigned(t.quantity)} units · {catalog.areaName(t.facility, t.zone)}, {catalog.facilityName(t.facility)}
            <span className={ws.sub}>
              {id} · {fmtStamp(t.occurredAt)}
            </span>
          </p>
          <div className={rc.compare} role="group" aria-label="Recorded stock before and after">
            <div>
              <span className={rc.label}>Before</span>
              <b>
                <Units value={detail.value.balanceBefore} />
              </b>
            </div>
            <Icon name="arrowRight" size={18} />
            <div>
              <span className={rc.label}>After</span>
              <b>
                <Units value={detail.value.balanceAfter} />
              </b>
            </div>
          </div>
          <details className={tx.why}>
            <summary>Details and source</summary>
          <dl className={rc.facts}>
            <div>
              <dt>Document</dt>
              <dd>{t.documentRef ?? "None"}</dd>
            </div>
            <div>
              <dt>Happened</dt>
              <dd>{fmtStamp(t.occurredAt)}</dd>
            </div>
            <div>
              <dt>Recorded</dt>
              <dd>{fmtStamp(t.recordedAt)}</dd>
            </div>
            <div>
              <dt>Reported by</dt>
              <dd>{t.reportedActor ?? "Not reported"}</dd>
            </div>
            {t.counterparty ? (
              <div>
                <dt>Other party</dt>
                <dd>{t.counterparty}</dd>
              </div>
            ) : null}
            {t.compensates ? (
              <div>
                <dt>Cancels out</dt>
                <dd>
                  <button type="button" className={ws.link} onClick={() => onSelect(t.compensates!)}>
                    {t.compensates}
                  </button>
                </dd>
              </div>
            ) : null}
          </dl>
          </details>
          <div className={rc.links}>
            <Link href={`/app/workspace/history?mode=after&txn=${encodeURIComponent(t.transactionId)}&facility=${t.facility}&zone=${t.zone}&sku=${t.sku}`}>Stock at this moment</Link>
          </div>
        </>
      ) : null}
    </>
  );
}
