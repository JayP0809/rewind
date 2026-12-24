"use client";

import { replaceQuery } from "@/lib/url";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useSession } from "@/views/shared/session";
import { useLinks } from "@/views/shared/links";
import { Icon } from "@/views/shared/Icon";
import {
  DEFAULT_QUERY,
  INTEGRITY_LABEL,
  INTEGRITY_STATUSES,
  SORT_KEYS,
  SORT_LABEL,
  TXN_TYPES,
  TYPE_LABEL,
  hasFilters,
  inspectTransaction,
  integrityIndex,
  integrityOf,
  minuteOf,
  objectLabels,
  pageOf,
  queryParams,
  searchTransactions,
  type TxnQuery,
} from "@/rewind/ledger/explorer";
import { areaName, plainIncidentTitle as pit, productNameOf } from "@/rewind/plain/labels";
import { incidentStatus } from "@/rewind/model/engine";
import { fmtClock, fmtDate, fmtSigned, fmtUnits } from "@/rewind/model/format";
import type { IncidentSpec, OperationalState } from "@/rewind/model/types";
import { TransactionInspector } from "./TransactionInspector";
import styles from "./TransactionExplorer.module.css";

const DAY_MS = 86_400_000;

/** The open incident's product, area and day as a ready-made filter, with a plain description of it. */
function incidentScope(state: OperationalState, incident: IncidentSpec | null) {
  if (!incident) return null;
  const dup = state.transactions.find((t) => t.id === incident.duplicateTxnId);
  const zone = state.zones.find((z) => z.id === incident.zoneId);
  const facility = state.facilities.find((f) => f.id === incident.facilityId);
  if (!dup || !zone || !facility) return null;
  const day = dup.at.slice(0, 10);
  const filter: Partial<TxnQuery> = { facility: incident.facilityId, zone: zone.code, q: incident.sku, from: `${day}T00:00`, to: `${day}T23:59` };
  return { filter, label: `${productNameOf(incident.sku)}, ${areaName(zone.code)}, ${facility.name}, ${fmtDate(dup.at)}` };
}

/**
 * Transaction workspace: the shared session ledger as a searchable list, with
 * a read-only inspector. Query and selection live in the URL (replaced, not
 * pushed) so any view can be shared; the ledger itself is never copied.
 */
export function TransactionExplorer({ initialQuery, initialTxn }: { initialQuery: TxnQuery; initialTxn: string | null }) {
  const links = useLinks();
  const demo = useSession();
  const { state } = demo;
  const index = useMemo(() => integrityIndex(state), [state]);
  const labels = useMemo(() => objectLabels(state), [state]);
  const [query, setQuery] = useState<TxnQuery>(() => {
    if (!initialTxn || initialQuery.page !== 1) return initialQuery;
    const page = pageOf(searchTransactions(state, initialQuery, index), initialTxn);
    return page ? { ...initialQuery, page } : initialQuery;
  });
  const [selected, setSelected] = useState<string | null>(initialTxn);
  const [search, setSearch] = useState(initialQuery.q);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const tableRef = useRef<HTMLTableSectionElement>(null);
  const focusInspector = useRef(false);
  const returnFocus = useRef<string | null>(null);

  const openIncidents = state.incidents.filter((i) => incidentStatus(state, i) === "open");
  // The page opens on what matters: the open incident's product, area and day. Searching, filtering or
  // asking for everything leaves that view; the full history is always one press away.
  const incident = useMemo(() => state.incidents.find((i) => incidentStatus(state, i) === "open") ?? null, [state]);
  const [scoped, setScoped] = useState(() => {
    const first = incidentScope(state, incident);
    if (!first || hasFilters(initialQuery) || initialQuery.page !== 1 || initialQuery.q) return false;
    // A link to one transaction keeps the focused view only when that transaction belongs to it.
    return !initialTxn || searchTransactions(state, { ...initialQuery, ...first.filter }, index).rows.some((t) => t.id === initialTxn);
  });
  const scope = useMemo(() => incidentScope(state, incident), [state, incident]);
  const inScope = scoped && scope !== null;
  const result = useMemo(() => searchTransactions(state, inScope ? { ...query, ...scope!.filter } : query, index), [state, inScope, scope, query, index]);
  const detail = useMemo(() => (selected ? inspectTransaction(state, selected, index) : null), [state, selected, index]);
  const position = selected ? result.rows.findIndex((t) => t.id === selected) : -1;

  // Keep the URL shareable without adding history entries for every keystroke.
  useEffect(() => {
    const p = new URLSearchParams(queryParams(query, selected));
    const s = p.toString();
    replaceQuery(new URLSearchParams(s));
  }, [query, selected]);

  // Search applies as you type, after a short pause.
  useEffect(() => {
    if (search === query.q) return;
    const t = window.setTimeout(() => setQuery((q) => ({ ...q, q: search, page: 1 })), 180);
    return () => window.clearTimeout(t);
  }, [search, query.q]);

  useEffect(() => {
    if (focusInspector.current && detail) {
      headingRef.current?.focus({ preventScroll: false });
      focusInspector.current = false;
    }
  }, [detail]);

  // Closing the inspector puts keyboard focus back on the posting it showed.
  useEffect(() => {
    if (selected || !returnFocus.current) return;
    tableRef.current?.querySelector<HTMLButtonElement>(`button[data-id="${returnFocus.current}"]`)?.focus();
    returnFocus.current = null;
  }, [selected]);

  const update = (patch: Partial<TxnQuery>) => {
    setScoped(false);
    setQuery((q) => ({ ...q, ...patch, page: patch.page ?? 1 }));
  };
  const clear = () => {
    setSearch("");
    setQuery({ ...DEFAULT_QUERY, sort: query.sort });
  };

  const select = (id: string | null, focus = false) => {
    if (demo.preview) demo.cancelPreview();
    focusInspector.current = focus;
    if (!id) returnFocus.current = selected;
    setSelected(id);
    if (id) {
      const page = pageOf(result, id);
      if (page && page !== result.page) setQuery((q) => ({ ...q, page }));
    }
  };

  const step = (delta: -1 | 1) => {
    const next = result.rows[position + delta];
    if (next) select(next.id);
  };

  const onRowsKey = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const rows = result.pageRows;
    const at = rows.findIndex((t) => t.id === (document.activeElement as HTMLElement | null)?.dataset.id);
    const next = rows[Math.min(rows.length - 1, Math.max(0, (at < 0 ? -1 : at) + (e.key === "ArrowDown" ? 1 : -1)))];
    if (!next) return;
    setSelected(next.id);
    tableRef.current?.querySelector<HTMLButtonElement>(`button[data-id="${next.id}"]`)?.focus();
  };

  const range = (days: number | null) => {
    if (days === null) return update({ from: null, to: null });
    const end = Date.parse(state.now);
    const start = days === 0 ? Date.parse(`${state.now.slice(0, 10)}T00:00:00.000Z`) : end - days * DAY_MS;
    update({ from: minuteOf(new Date(Math.max(start, Date.parse(state.windowStart))).toISOString()), to: minuteOf(state.now) });
  };

  const zoneCodes = useMemo(() => {
    const seen = new Map<string, string>();
    for (const z of state.zones) if (!seen.has(z.code)) seen.set(z.code, areaName(z.code));
    return [...seen];
  }, [state.zones]);
  const facilityName = (id: string) => state.facilities.find((f) => f.id === id)?.city ?? id;
  const zoneCode = (id: string) => {
    const z = state.zones.find((x) => x.id === id);
    return z ? areaName(z.code) : id;
  };
  const productName = (sku: string) => state.products.find((p) => p.sku === sku)?.name ?? "Unknown product";
  const filtered = hasFilters(query);
  const activeFilters = [query.type, query.integrity, query.facility, query.zone, query.from || query.to].filter(Boolean).length;
  const firstRow = (result.page - 1) * 50 + 1;
  const missing = selected && !detail;

  return (
    <div className={styles.root} data-inspecting={!!detail || !!missing}>
      <section className={styles.ledger} aria-labelledby="txn-h">
        <div className={styles.head}>
          <div className={styles.titleRow}>
            <h1 id="txn-h">Transactions</h1>
            <p className={styles.count} role="status" aria-live="polite">
              {inScope
                ? `${fmtUnits(result.rows.length)} entries for this problem`
                : result.rows.length === result.ledgerTotal
                  ? `${fmtUnits(result.ledgerTotal)} transactions`
                  : `${fmtUnits(result.rows.length)} of ${fmtUnits(result.ledgerTotal)} transactions match`}
            </p>
          </div>

          {openIncidents.map((i) => (
            <div key={i.id} className={styles.alert} role="note">
              <Icon name="alert" size={16} />
              <span>
                <b>{pit(i.title)}</b>
              </span>
              <button type="button" onClick={() => select(i.duplicateTxnId, true)}>
                See the repeated entry
              </button>
            </div>
          ))}

          {inScope ? (
            <p className={styles.scope}>
              <span>{scope!.label}</span>
              <button type="button" onClick={() => setScoped(false)}>
                Show all {fmtUnits(result.ledgerTotal)} transactions
              </button>
            </p>
          ) : null}

          <form className={styles.filters} role="search" aria-label="Filter transactions" onSubmit={(e) => e.preventDefault()}>
            <label className={styles.searchField}>
              <span className={styles.srOnly}>Search by transaction ID, product, facility, area or source document</span>
              <Icon name="search" size={15} />
              <input
                type="search"
                value={search}
                maxLength={60}
                placeholder="Search product or document"
                onChange={(e) => setSearch(e.target.value.replace(/[^\w\s.,:()/+-]/g, ""))}
              />
            </label>
            <button type="button" className={styles.moreToggle} aria-expanded={filtersOpen} aria-controls="txn-more" onClick={() => setFiltersOpen((v) => !v)}>
              Filters{activeFilters ? ` (${activeFilters})` : ""}
              <Icon name={filtersOpen ? "chevronUp" : "chevronDown"} size={14} />
            </button>
            <div id="txn-more" className={styles.more} data-open={filtersOpen}>
            <label className={styles.field}>
              <span>Type</span>
              <select value={query.type ?? ""} onChange={(e) => update({ type: (e.target.value || null) as TxnQuery["type"] })}>
                <option value="">All types</option>
                {TXN_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span>Record status</span>
              <select value={query.integrity ?? ""} onChange={(e) => update({ integrity: (e.target.value || null) as TxnQuery["integrity"] })}>
                <option value="">Any status</option>
                {INTEGRITY_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {INTEGRITY_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span>Facility</span>
              <select value={query.facility ?? ""} onChange={(e) => update({ facility: (e.target.value || null) as TxnQuery["facility"] })}>
                <option value="">All facilities</option>
                {state.facilities.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span>Area</span>
              <select value={query.zone ?? ""} onChange={(e) => update({ zone: e.target.value || null })}>
                <option value="">All areas</option>
                {zoneCodes.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className={styles.range}>
              <legend>Time (UTC)</legend>
              <label>
                <span className={styles.srOnly}>From, UTC</span>
                <input type="datetime-local" value={query.from ?? ""} min={minuteOf(state.windowStart)} max={minuteOf(state.now)} onChange={(e) => update({ from: e.target.value || null })} />
              </label>
              <span aria-hidden="true">to</span>
              <label>
                <span className={styles.srOnly}>To, UTC</span>
                <input type="datetime-local" value={query.to ?? ""} min={minuteOf(state.windowStart)} max={minuteOf(state.now)} onChange={(e) => update({ to: e.target.value || null })} />
              </label>
              <span className={styles.presets}>
                <button type="button" onClick={() => range(0)}>Today</button>
                <button type="button" onClick={() => range(7)}>7 days</button>
                <button type="button" onClick={() => range(null)}>All 30 days</button>
              </span>
            </fieldset>
            <label className={styles.field}>
              <span>Sort</span>
              <select value={query.sort} onChange={(e) => update({ sort: e.target.value as TxnQuery["sort"] })}>
                {SORT_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {SORT_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={styles.clear} onClick={clear} disabled={!filtered && !search}>
              Clear filters
            </button>
          {result.rows.length ? (
            <details className={styles.totals}>
              <summary>
                Totals: net {fmtSigned(result.summary.net)} units
              </summary>
            <dl className={styles.summary} aria-label="Summary of matching transactions">
              <div>
                <dt>Net effect</dt>
                <dd>{fmtSigned(result.summary.net)} units</dd>
              </div>
              <div>
                <dt>Stock coming in</dt>
                <dd>{fmtUnits((result.summary.byType.receipt ?? 0) + (result.summary.byType.transfer_in ?? 0))}</dd>
              </div>
              <div>
                <dt>Stock going out</dt>
                <dd>{fmtUnits((result.summary.byType.sale ?? 0) + (result.summary.byType.transfer_out ?? 0))}</dd>
              </div>
              <div>
                <dt>Stock adjustments</dt>
                <dd>{fmtUnits(result.summary.byType.adjustment ?? 0)}</dd>
              </div>
              <div data-alert={(result.summary.byIntegrity.flagged ?? 0) > 0}>
                <dt>Flagged</dt>
                <dd>{fmtUnits(result.summary.byIntegrity.flagged ?? 0)}</dd>
              </div>
              <div>
                <dt>Corrective transactions</dt>
                <dd>{fmtUnits(result.summary.byIntegrity.compensation ?? 0)}</dd>
              </div>
              <div>
                <dt>Span</dt>
                <dd>
                  {result.summary.first ? fmtDate(result.summary.first) : ""}
                  {result.summary.first && result.summary.last && fmtDate(result.summary.first) !== fmtDate(result.summary.last) ? ` to ${fmtDate(result.summary.last)}` : ""}
                </dd>
              </div>
            </dl>
            </details>
          ) : null}
            </div>
          </form>

        </div>

        {result.rows.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <caption className={styles.srOnly}>
                Transactions {firstRow} to {firstRow + result.pageRows.length - 1}, {SORT_LABEL[query.sort].toLowerCase()}. Use the arrow keys to move between transactions.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Time (UTC)</th>
                  <th scope="col">Product</th>
                  <th scope="col">Where</th>
                  <th scope="col" className={styles.num}>
                    Change
                  </th>
                  <th scope="col">
                    <span className={styles.srOnly}>Record status</span>
                  </th>
                </tr>
              </thead>
              <tbody ref={tableRef} onKeyDown={onRowsKey}>
                {result.pageRows.map((t) => {
                  const integrity = integrityOf(index, t.id).status;
                  return (
                    <tr key={t.id} aria-selected={selected === t.id} data-status={integrity} onClick={() => select(t.id)}>
                      <td className={styles.mono}>
                        <span className={styles.date}>{fmtDate(t.at)}</span> {fmtClock(t.at)}
                      </td>
                      <td>
                        <button
                          type="button"
                          className={styles.rowBtn}
                          data-id={t.id}
                          data-hint={`Transaction ${t.id}, document ${t.sourceRef}. Product ID ${t.sku}.`}
                          aria-label={`${productName(t.sku)}, ${TYPE_LABEL[t.type]}, transaction ${t.id}`}
                          aria-pressed={selected === t.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            select(t.id, window.matchMedia("(max-width: 900px)").matches);
                          }}
                        >
                          {productName(t.sku)}
                        </button>
                        <span className={styles.doc}>
                          {TYPE_LABEL[t.type]} · {t.sourceRef}
                        </span>
                      </td>
                      <td>
                        {facilityName(t.facilityId)}
                        <span className={styles.doc}>{zoneCode(t.zoneId)}</span>
                      </td>
                      <td className={styles.num} data-sign={t.qty < 0 ? "neg" : "pos"}>
                        {fmtSigned(t.qty)}
                      </td>
                      <td>
                        {integrity === "none" ? (
                          <span className={styles.srOnly}>{INTEGRITY_LABEL.none}</span>
                        ) : (
                          <span className={styles.integrity} data-status={integrity}>
                            {INTEGRITY_LABEL[integrity]}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {result.pages > 1 ? (
              <nav className={styles.pager} aria-label="Result pages">
                <button type="button" onClick={() => update({ page: result.page - 1 })} disabled={result.page === 1}>
                  <Icon name="prev" size={14} /> Newer page
                </button>
                <span>
                  Page {result.page} of {result.pages}, transactions {fmtUnits(firstRow)} to {fmtUnits(firstRow + result.pageRows.length - 1)}
                </span>
                <button type="button" onClick={() => update({ page: result.page + 1 })} disabled={result.page === result.pages}>
                  Older page <Icon name="next" size={14} />
                </button>
              </nav>
            ) : null}
          </div>
        ) : (
          <div className={styles.empty} role="status">
            {result.ledgerTotal === 0 ? (
              <p>The transaction history is empty.</p>
            ) : result.invalidRange ? (
              <>
                <p>The start of the time range is after its end, so nothing can match.</p>
                <button type="button" className={styles.clear} onClick={() => range(null)}>
                  Reset the time range
                </button>
              </>
            ) : (
              <>
                <p>No transactions match these filters.</p>
                <button type="button" className={styles.clear} onClick={clear}>
                  Clear filters
                </button>
              </>
            )}
          </div>
        )}
      </section>

      {detail || missing ? (
        <aside className={styles.inspector} aria-label={detail ? `Transaction ${detail.txn.id}` : "Transaction inspector"} onKeyDown={(e) => e.key === "Escape" && detail && select(null)}>
          {detail ? (
            <TransactionInspector
              ref={headingRef}
              d={detail}
              now={state.now}
              links={links}
              objectLabel={(id) => labels.get(id) ?? (id.startsWith("vehicle:") ? `Trailer for ${id.slice(8)}` : id)}
              position={position >= 0 ? { index: position, total: result.rows.length } : null}
              onStep={step}
              onSelect={(id) => select(id, true)}
              onClose={() => select(null)}
              preview={demo.preview}
              onPreview={demo.startPreview}
              onApply={demo.apply}
              onCancelPreview={demo.cancelPreview}
            />
          ) : missing ? (
            <div className={styles.placeholder} role="status">
              <h2>{selected} is not in this session&apos;s transaction history</h2>
              <p>It may be a corrective transaction that has not been approved here, or the demo was reset. Nothing was created.</p>
              <button type="button" className={styles.clear} onClick={() => select(null)}>
                Dismiss
              </button>
            </div>
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}
