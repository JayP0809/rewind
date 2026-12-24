"use client";

import { useCallback, useRef, useState } from "react";
import { fmtSigned, fmtUnits } from "@/rewind/model/format";
import { attemptFor, type Attempt } from "@/rewind/remote/attempts";
import { outcomeUnknown, type ApiFailure, type MovementBody } from "@/rewind/remote/client";
import { MOVEMENT_KINDS, checkMovement, type MovementKind } from "@/rewind/remote/rules";
import type { Movement } from "@/rewind/remote/schemas";
import rc from "../recovery/RecoveryCenter.module.css";
import tx from "../transactions/TransactionExplorer.module.css";
import { Failure, Loading, Select, type Catalog } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

/**
 * Records one movement. The person reviews the change before it is sent; the server refuses it
 * if the stock moved in the meantime; an unanswered request can only be resent unchanged.
 */
export function RecordMovement({ catalog, onRecorded, onClose }: { catalog: Catalog; onRecorded: (movement: Movement) => void; onClose: () => void }) {
  const { client } = useWorkspace();
  const [facility, setFacility] = useState("");
  const [zone, setZone] = useState("");
  const [sku, setSku] = useState("");
  const [kind, setKind] = useState<MovementKind>("receipt");
  const [units, setUnits] = useState("");
  const [documentRef, setDocumentRef] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [review, setReview] = useState<{ body: MovementBody; before: number; after: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [done, setDone] = useState<Movement | null>(null);
  const attempt = useRef<Attempt | null>(null);

  const chosen = Boolean(facility && zone && sku);
  const position = useRemote(
    useCallback(
      async (signal: AbortSignal) => {
        if (!chosen) return { ok: true as const, value: null };
        const result = await client.inventory({ facility, zone, sku, size: 1 }, signal);
        return result.ok ? { ok: true as const, value: result.value.items[0] ?? null } : result;
      },
      [client, chosen, facility, zone, sku],
    ),
  );
  const stock = position.state === "ready" ? position.value : null;
  const unanswered = error !== null && outcomeUnknown(error);
  const locked = busy || unanswered || review !== null;

  const toReview = () => {
    setError(null);
    setDone(null);
    const check = checkMovement({ kind, units, documentRef }, chosen ? stock : null);
    if (!check.ok) return setProblem(chosen && position.state === "ready" && !stock ? "No stock is tracked for that product in that area." : check.problem);
    setProblem(null);
    const intent = JSON.stringify([kind, facility, zone, sku, check.quantity, check.documentRef, stock!.version]);
    attempt.current = attemptFor(attempt.current, intent);
    setReview({
      before: stock!.quantity!,
      after: check.after,
      body: {
        transactionId: attempt.current.transactionId,
        type: MOVEMENT_KINDS[kind].type,
        facility,
        zone,
        sku,
        quantity: check.quantity,
        documentRef: check.documentRef,
        expectedPositionVersion: stock!.version,
      },
    });
  };

  const send = async () => {
    if (!review || !attempt.current) return;
    setBusy(true);
    setError(null);
    const result = await client.recordMovement(review.body, attempt.current.idempotencyKey);
    setBusy(false);
    if (result.ok) {
      attempt.current = null;
      setReview(null);
      setUnits("");
      setDocumentRef("");
      setDone(result.value);
      position.reload();
      onRecorded(result.value);
      return;
    }
    setError(result.error);
    // Refused for certain: go back to editing, with the current figure re-read.
    if (!outcomeUnknown(result.error)) {
      setReview(null);
      position.reload();
    }
  };

  return (
    <>
      <div className={tx.inspHead}>
        <h2 className={ws.panelTitle}>
          Record a movement
        </h2>
        <button type="button" className={rc.ghost} onClick={onClose} disabled={busy}>
          Close
        </button>
      </div>

      {done ? (
        <div className={rc.block} data-tone="verified" role="status">
          <p>
            <b>Recorded as {done.transactionId}.</b> Stock went from {fmtUnits(done.balanceBefore)} to {fmtUnits(done.balanceAfter)}.
            {done.replayed ? " The server had already received this request, so it was applied once." : ""}
          </p>
        </div>
      ) : null}

      <form
        className={ws.form}
        onSubmit={(e) => {
          e.preventDefault();
          toReview();
        }}
      >
        <Select label="What happened" value={kind} disabled={locked} onChange={(v) => setKind(v as MovementKind)}>
          {Object.entries(MOVEMENT_KINDS).map(([key, k]) => (
            <option key={key} value={key}>
              {k.label}
            </option>
          ))}
        </Select>
        <Select label="Facility" value={facility} disabled={locked} onChange={setFacility}>
          <option value="">Choose a facility</option>
          {catalog.facilities.map((f) => (
            <option key={f.code} value={f.code}>
              {f.name}
            </option>
          ))}
        </Select>
        <Select label="Area" value={zone} disabled={locked} onChange={setZone}>
          <option value="">Choose an area</option>
          {catalog.areas.map((a) => (
            <option key={a.code} value={a.code}>
              {a.name}
            </option>
          ))}
        </Select>
        <Select label="Product" value={sku} disabled={locked} onChange={setSku}>
          <option value="">Choose a product</option>
          {catalog.products.map((p) => (
            <option key={p.sku} value={p.sku}>
              {p.name}
            </option>
          ))}
        </Select>
        {chosen && position.state === "loading" ? <Loading what="the current stock" /> : null}
        {position.state === "failed" ? <Failure error={position.error} onRetry={position.reload} /> : null}
        {chosen && position.state === "ready" ? (
          <p className={rc.muted} role="status">
            {stock ? (stock.quantity === null ? "Recorded now: unknown." : `Recorded now: ${fmtUnits(stock.quantity)} units.`) : "No stock is tracked for that product in that area."}
          </p>
        ) : null}
        <label>
          Units
          <input className={ws.input} type="text" inputMode="numeric" maxLength={7} value={units} disabled={locked} onChange={(e) => setUnits(e.target.value)} />
        </label>
        <label>
          Document reference
          <input className={ws.input} type="text" maxLength={64} placeholder="For example PO-5012" value={documentRef} disabled={locked} onChange={(e) => setDocumentRef(e.target.value)} />
        </label>
        {problem ? (
          <p className={rc.unavailable} role="alert">
            {problem}
          </p>
        ) : null}
        {review ? null : (
          <div className={rc.actions}>
            <button type="submit" className={rc.primary} disabled={busy || position.state === "loading"}>
              Review
            </button>
          </div>
        )}
      </form>

      {error ? <Failure error={error} write /> : null}

      {review ? (
        <section className={rc.block} data-tone="preview" aria-label="Review the movement">
          <p>
            Stock will go from <b>{fmtUnits(review.before)}</b> to <b>{fmtUnits(review.after)}</b> ({fmtSigned(review.body.quantity)}). Entries cannot be edited or deleted afterwards.
          </p>
          <div className={rc.actions}>
            <button type="button" className={rc.primary} disabled={busy} onClick={() => void send()}>
              {busy ? "Recording" : unanswered ? "Send the same request again" : "Record it"}
            </button>
            <button
              type="button"
              className={rc.ghost}
              disabled={busy}
              onClick={() => {
                // After an unanswered request the history is the only way to know what happened.
                if (unanswered) onClose();
                else setReview(null);
              }}
            >
              {unanswered ? "Close and check the history" : "Change it"}
            </button>
          </div>
        </section>
      ) : null}
    </>
  );
}
