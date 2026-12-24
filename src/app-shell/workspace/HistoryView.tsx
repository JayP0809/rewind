"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { fmtSigned, fmtUnits } from "@/rewind/model/format";
import type { PointInHistory, ScopeQuery } from "@/rewind/remote/client";
import { ID_PATTERN } from "@/rewind/remote/rules";
import { Popover } from "@/views/shared/Popover";
import rc from "../recovery/RecoveryCenter.module.css";
import tx from "../transactions/TransactionExplorer.module.css";
import { Failure, Loading, Pager, ScopeFields, Select, Units, useCatalog, type Catalog } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

type Mode = "after" | "before" | "time" | "opening";

function pointOf(mode: Mode, value: string): PointInHistory | null {
  if (mode === "opening") return { opening: true };
  if (mode === "time") {
    const at = new Date(`${value}Z`);
    return value && !Number.isNaN(at.getTime()) ? { recordedAt: at.toISOString() } : null;
  }
  if (!ID_PATTERN.test(value)) return null;
  return mode === "after" ? { afterTransaction: value } : { beforeTransaction: value };
}

export function HistoryView() {
  const catalog = useCatalog();
  const params = useSearchParams();
  const initialMode: Mode = params.get("mode") === "before" ? "before" : "after";
  const [mode, setMode] = useState<Mode>(initialMode);
  const [value, setValue] = useState(params.get("txn") ?? "");
  const [scope, setScope] = useState(() => ({ facility: params.get("facility") ?? "", zone: params.get("zone") ?? "", sku: params.get("sku") ?? "" }));
  const [problem, setProblem] = useState(false);
  const [asked, setAsked] = useState<{ point: PointInHistory; scope: ScopeQuery } | null>(() => {
    const point = params.get("txn") ? pointOf(initialMode, params.get("txn")!) : null;
    return point ? { point, scope } : null;
  });

  return (
    <main className={ws.page}>
      <h1>
        Time Machine <span className={ws.tag}>Read-only</span>
      </h1>
      <form
        className={ws.fields}
        onSubmit={(e) => {
          e.preventDefault();
          const point = pointOf(mode, value.trim());
          setProblem(!point);
          if (point) setAsked({ point, scope });
        }}
      >
        <Select
          label="Point in history"
          value={mode}
          onChange={(v) => {
            setMode(v as Mode);
            setValue("");
          }}
        >
          <option value="after">Just after an entry</option>
          <option value="before">Just before an entry</option>
          <option value="time">At a date and time</option>
          <option value="opening">At the start (starting amounts)</option>
        </Select>
        {mode === "time" ? (
          <label className={tx.field}>
            <span>Recorded by (UTC)</span>
            <input className={ws.input} type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
        ) : mode !== "opening" ? (
          <label className={tx.field}>
            <span>Entry number</span>
            <input className={ws.input} maxLength={64} value={value} placeholder="For example TX-88214" onChange={(e) => setValue(e.target.value)} />
          </label>
        ) : null}
        <Popover label="Narrow it down" align="start" count={[scope.facility, scope.zone, scope.sku].filter(Boolean).length}>
          <div className={ws.fields}>
            <ScopeFields catalog={catalog} value={scope} onChange={setScope} />
          </div>
        </Popover>
        <button type="submit" className={rc.primary}>
          Show stock then
        </button>
      </form>
      {problem ? (
        <p className={rc.unavailable} role="alert">
          {mode === "time" ? "Choose a date and time." : "Enter an entry number, such as TX-88214."}
        </p>
      ) : null}
      {asked ? <At key={JSON.stringify(asked)} asked={asked} catalog={catalog} /> : <p className={rc.empty}>
          Pick a moment to see the stock as it was then, or open an entry in{" "}
          <Link className={ws.link} href="/app/workspace/transactions">
            Transactions
          </Link>
          .
        </p>}
    </main>
  );
}

function At({ asked, catalog }: { asked: { point: PointInHistory; scope: ScopeQuery }; catalog: Catalog }) {
  const { client } = useWorkspace();
  const [page, setPage] = useState(0);
  const [compare, setCompare] = useState<{ facility: string; zone: string; sku: string } | null>(null);
  const view = useRemote(useCallback((signal: AbortSignal) => client.history({ ...asked.scope, ...asked.point, page, size: 25 }, signal), [client, asked, page]));

  if (view.state === "loading") return <Loading what="stock at that point" />;
  if (view.state === "failed") return <Failure error={view.error} onRetry={view.reload} />;
  const { positions, total, unknownPositions, sequence, currentSequence } = view.value;

  return (
    <>
      <section className={rc.block} aria-labelledby="ws-then">
        <h3 id="ws-then">Stock at that point</h3>
        <p>
          {sequence === null ? "Before the first entry. " : `After entry number ${fmtUnits(sequence)} of ${fmtUnits(currentSequence)} in this workspace. `}
          {total !== null
            ? `${fmtUnits(total)} units recorded across this selection.`
            : `No single total: ${fmtUnits(unknownPositions)} of these have no known starting amount.`}
        </p>
        {positions.items.length ? (
          <>
            <div className={ws.scroll}>
              <table className={ws.table}>
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Where</th>
                    <th scope="col" data-num>
                      Recorded then
                    </th>
                    <th scope="col">With later fixes</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.items.map((p) => (
                    <tr key={`${p.facility}/${p.zone}/${p.sku}`}>
                      <td>
                        <span data-hint={p.sku} tabIndex={0}>
                          {catalog.productName(p.sku)}
                        </span>
                      </td>
                      <td>
                        {catalog.facilityName(p.facility)}
                        <span className={ws.sub}>{catalog.areaName(p.facility, p.zone)}</span>
                      </td>
                      <td data-num>
                        <Units value={p.quantity} />
                      </td>
                      <td>
                        <button type="button" className={ws.link} onClick={() => setCompare({ facility: p.facility, zone: p.zone, sku: p.sku })}>
                          Compare
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={positions.page} totalPages={positions.totalPages} totalItems={positions.totalItems} onPage={setPage} />
          </>
        ) : (
          <p>Nothing had been recorded for this selection by then.</p>
        )}
      </section>
      {compare ? <Corrected key={`${compare.facility}/${compare.zone}/${compare.sku}`} position={compare} point={asked.point} catalog={catalog} /> : null}
    </>
  );
}

function Corrected({ position, point, catalog }: { position: Required<ScopeQuery>; point: PointInHistory; catalog: Catalog }) {
  const { client } = useWorkspace();
  const view = useRemote(useCallback((signal: AbortSignal) => client.retrospective({ ...position, ...point }, signal), [client, position, point]));
  return (
    <section className={rc.block} data-tone="preview" aria-live="polite" aria-label="Compared with later fixes">
      <h3>
        {catalog.productName(position.sku)}, {catalog.facilityName(position.facility)}, {catalog.areaName(position.facility, position.zone)}
      </h3>
      {view.state === "loading" ? <Loading what="the comparison" /> : null}
      {view.state === "failed" ? <Failure error={view.error} onRetry={view.reload} /> : null}
      {view.state === "ready" ? (
        <>
          <dl className={rc.facts}>
            <div>
              <dt>What the records said then</dt>
              <dd>
                <Units value={view.value.recorded} />
              </dd>
            </div>
            <div>
              <dt>Read again with fixes made later</dt>
              <dd>
                <Units value={view.value.corrected} />
                {view.value.recorded !== null && view.value.corrected !== null && view.value.corrected !== view.value.recorded ? (
                  <small> ({fmtSigned(view.value.corrected - view.value.recorded)})</small>
                ) : null}
              </dd>
            </div>
          </dl>
          <p className={rc.muted}>
            {view.value.laterCompensations.length
              ? `Later corrective entries counted: ${view.value.laterCompensations.join(", ")}. What was recorded then is not rewritten.`
              : "No fix made later changes this figure."}
          </p>
        </>
      ) : null}
    </section>
  );
}
