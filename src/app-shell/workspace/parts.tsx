"use client";

import { useCallback, useMemo, type ReactNode } from "react";
import { fmtUnits } from "@/rewind/model/format";
import { failureMessage } from "@/rewind/plain/workspace";
import type { ApiFailure, Result } from "@/rewind/remote/client";
import type { Facility, Product } from "@/rewind/remote/schemas";
import rc from "../recovery/RecoveryCenter.module.css";
import tx from "../transactions/TransactionExplorer.module.css";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

export function Loading({ what }: { what: string }) {
  return (
    <p className={ws.loading} role="status">
      Loading {what}
    </p>
  );
}

export function Failure({ error, write, onRetry, retryLabel = "Try again" }: { error: ApiFailure; write?: boolean; onRetry?: () => void; retryLabel?: string }) {
  const message = failureMessage(error, write);
  return (
    <div className={ws.failure} role="alert">
      <p>
        <b>{message.headline}.</b> {message.detail}
      </p>
      {message.retry && onRetry ? (
        <button type="button" className={rc.ghost} onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

/** A recorded amount. Unknown is said in words and never shown as zero. */
export function Units({ value }: { value: number | null }) {
  return value === null ? <span className={rc.unavailable}>Unknown</span> : <>{fmtUnits(value)}</>;
}

export function Pager({ page, totalPages, totalItems, onPage }: { page: number; totalPages: number; totalItems: number; onPage: (page: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <div className={tx.pager}>
      <button type="button" disabled={page <= 0} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span>
        Page {fmtUnits(page + 1)} of {fmtUnits(totalPages)} ({fmtUnits(totalItems)} in total)
      </span>
      <button type="button" disabled={page + 1 >= totalPages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </div>
  );
}

export function Select({ label, value, onChange, children, disabled }: { label: string; value: string; onChange: (value: string) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className={tx.field}>
      <span>{label}</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

export interface Catalog {
  facilities: Facility[];
  products: Product[];
  /** Areas that hold stock, once each. */
  areas: { code: string; name: string }[];
  facilityName: (code: string) => string;
  areaName: (facility: string, zone: string) => string;
  productName: (sku: string) => string;
}

/** The workspace's facilities and products, as the server names them. */
export function useCatalog() {
  const { client } = useWorkspace();
  const load = useCallback(
    async (signal: AbortSignal): Promise<Result<{ facilities: Facility[]; products: Product[] }>> => {
      const [facilities, products] = await Promise.all([client.facilities(signal), client.products({ size: 100 }, signal)]);
      if (!facilities.ok) return facilities;
      if (!products.ok) return products;
      return { ok: true, value: { facilities: facilities.value, products: products.value.items } };
    },
    [client],
  );
  const remote = useRemote(load);
  const value = remote.state === "ready" ? remote.value : null;
  return useMemo<Catalog>(() => {
    const facilities = value?.facilities ?? [];
    const products = value?.products ?? [];
    const areas = new Map<string, string>();
    for (const f of facilities) for (const z of f.zones) if (z.holdsStock) areas.set(z.code, z.name);
    return {
      facilities,
      products,
      areas: [...areas].map(([code, name]) => ({ code, name })),
      facilityName: (code) => facilities.find((f) => f.code === code)?.name ?? code,
      areaName: (facility, zone) => facilities.find((f) => f.code === facility)?.zones.find((z) => z.code === zone)?.name ?? zone,
      productName: (sku) => products.find((p) => p.sku === sku)?.name ?? sku,
    };
  }, [value]);
}

export function ScopeFields({ catalog, value, onChange }: { catalog: Catalog; value: { facility: string; zone: string; sku: string }; onChange: (next: { facility: string; zone: string; sku: string }) => void }) {
  return (
    <>
      <Select label="Facility" value={value.facility} onChange={(facility) => onChange({ ...value, facility })}>
        <option value="">All facilities</option>
        {catalog.facilities.map((f) => (
          <option key={f.code} value={f.code}>
            {f.name}
          </option>
        ))}
      </Select>
      <Select label="Area" value={value.zone} onChange={(zone) => onChange({ ...value, zone })}>
        <option value="">All areas</option>
        {catalog.areas.map((a) => (
          <option key={a.code} value={a.code}>
            {a.name}
          </option>
        ))}
      </Select>
      <Select label="Product" value={value.sku} onChange={(sku) => onChange({ ...value, sku })}>
        <option value="">All products</option>
        {catalog.products.map((p) => (
          <option key={p.sku} value={p.sku}>
            {p.name}
          </option>
        ))}
      </Select>
    </>
  );
}
