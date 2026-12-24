"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import rc from "../recovery/RecoveryCenter.module.css";
import { Popover } from "@/views/shared/Popover";
import { Failure, Loading, Pager, ScopeFields, Units, useCatalog } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

export function StockView() {
  const { client } = useWorkspace();
  const catalog = useCatalog();
  const [scope, setScope] = useState({ facility: "", zone: "", sku: "" });
  const [page, setPage] = useState(0);
  const [countPage, setCountPage] = useState(0);
  const stock = useRemote(useCallback((signal: AbortSignal) => client.inventory({ ...scope, page, size: 25 }, signal), [client, scope, page]));
  const counts = useRemote(useCallback((signal: AbortSignal) => client.counts({ ...scope, page: countPage, size: 10 }, signal), [client, scope, countPage]));

  return (
    <main className={ws.page}>
      <div className={ws.titleRow}>
        <h1>Stock</h1>
        <Popover label="Filter" count={[scope.facility, scope.zone, scope.sku].filter(Boolean).length}>
          <div className={ws.fields}>
            <ScopeFields
              catalog={catalog}
              value={scope}
              onChange={(next) => {
                setScope(next);
                setPage(0);
                setCountPage(0);
              }}
            />
          </div>
        </Popover>
      </div>

      <section className={rc.block} aria-label="Recorded stock">
        {stock.state === "loading" ? <Loading what="stock" /> : null}
        {stock.state === "failed" ? <Failure error={stock.error} onRetry={stock.reload} /> : null}
        {stock.state === "ready" ? (
          stock.value.items.length ? (
            <>
              {stock.value.items.some((i) => i.quantity === null) ? <p className={rc.muted}>Unknown means no starting amount was recorded. It is not zero.</p> : null}
              <div className={ws.scroll}>
                <table className={ws.table}>
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
                      <th scope="col">Where</th>
                      <th scope="col" data-num>
                        Recorded stock
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {stock.value.items.map((s) => (
                      <tr key={`${s.facility}/${s.zone}/${s.sku}`}>
                        <td>
                          <Link
                            href={`/app/workspace/transactions?facility=${s.facility}&zone=${s.zone}&sku=${s.sku}`}
                            data-hint={`${s.sku}. ${fmtUnits(s.eventCount)} entries, ${fmtSigned(s.netChange)} since the start. Open to see them.`}
                          >
                            {s.productName}
                          </Link>
                        </td>
                        <td>
                          {catalog.facilityName(s.facility)}
                          <span className={ws.sub}>{catalog.areaName(s.facility, s.zone)}</span>
                        </td>
                        <td data-num>
                          <Units value={s.quantity} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager page={stock.value.page} totalPages={stock.value.totalPages} totalItems={stock.value.totalItems} onPage={setPage} />
            </>
          ) : (
            <p>No stock is recorded for this selection.</p>
          )
        ) : null}
      </section>

      <details className={rc.block} data-fold open={counts.state === "failed" || undefined}>
        <summary><h3 id="ws-counts">Shelf counts</h3></summary>
        <p className={rc.muted}>Counts never change the records.</p>
        {counts.state === "loading" ? <Loading what="shelf counts" /> : null}
        {counts.state === "failed" ? <Failure error={counts.error} onRetry={counts.reload} /> : null}
        {counts.state === "ready" ? (
          counts.value.items.length ? (
            <>
              <div className={ws.scroll}>
                <table className={ws.table}>
                  <thead>
                    <tr>
                      <th scope="col">When counted</th>
                      <th scope="col">Where</th>
                      <th scope="col">What</th>
                      <th scope="col" data-num>
                        Counted
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {counts.value.items.map((c) => (
                      <tr key={c.countRef}>
                        <td>{fmtStamp(c.observedAt)}</td>
                        <td>
                          {catalog.facilityName(c.facility)}
                          <span className={ws.sub}>{catalog.areaName(c.facility, c.zone)}</span>
                        </td>
                        <td>{c.sku ? catalog.productName(c.sku) : "Every product in the area"}</td>
                        <td data-num>{fmtUnits(c.countedQuantity)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager page={counts.value.page} totalPages={counts.value.totalPages} totalItems={counts.value.totalItems} onPage={setCountPage} />
            </>
          ) : (
            <p>No shelf counts for this selection.</p>
          )
        ) : null}
      </details>
    </main>
  );
}
