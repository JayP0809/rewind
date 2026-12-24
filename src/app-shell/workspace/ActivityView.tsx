"use client";

import { useCallback, useState } from "react";
import { fmtStamp } from "@/rewind/model/format";
import { actionLabel, reasonLabel } from "@/rewind/plain/workspace";
import { PERMISSION } from "@/rewind/remote/rules";
import rc from "../recovery/RecoveryCenter.module.css";
import { Failure, Loading, Pager } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

export function ActivityView() {
  const { can } = useWorkspace();
  return (
    <main className={ws.page}>
      <h1>Activity</h1>
      {can(PERMISSION.audit) ? (
        <>
          <Changes />
          <Refusals />
        </>
      ) : (
        <p>Your role does not include reading the activity log.</p>
      )}
    </main>
  );
}

function useWho() {
  const { userId } = useWorkspace();
  return (actorKind: string, actorId: string) => (actorId === userId ? "You" : actorKind === "authenticated" ? "Another member" : "Rewind");
}

function Changes() {
  const { client } = useWorkspace();
  const who = useWho();
  const [page, setPage] = useState(0);
  const events = useRemote(useCallback((signal: AbortSignal) => client.auditEvents({ page, size: 20 }, signal), [client, page]));
  return (
    <section className={rc.block} aria-labelledby="ws-changes">
      <h3 id="ws-changes">Changes made</h3>
      {events.state === "loading" ? <Loading what="changes" /> : null}
      {events.state === "failed" ? <Failure error={events.error} onRetry={events.reload} /> : null}
      {events.state === "ready" ? (
        events.value.items.length ? (
          <>
            <div className={ws.scroll}>
              <table className={ws.table}>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">What</th>
                    <th scope="col">Who</th>
                    <th scope="col">About</th>
                  </tr>
                </thead>
                <tbody>
                  {events.value.items.map((e) => (
                    <tr key={e.id}>
                      <td>{fmtStamp(e.recordedAt)}</td>
                      <td>{actionLabel(e.action)}</td>
                      <td>{who(e.actorKind, e.actorId)}</td>
                      <td>{[e.incidentRef, e.transactionId].filter(Boolean).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={events.value.page} totalPages={events.value.totalPages} totalItems={events.value.totalItems} onPage={setPage} />
          </>
        ) : (
          <p>No changes recorded yet.</p>
        )
      ) : null}
    </section>
  );
}

function Refusals() {
  const { client } = useWorkspace();
  const who = useWho();
  const [page, setPage] = useState(0);
  const refused = useRemote(useCallback((signal: AbortSignal) => client.rejections({ page, size: 20 }, signal), [client, page]));
  return (
    <details className={rc.block} data-fold open={refused.state === "failed" || undefined}>
      <summary><h3 id="ws-refused">Attempts that were refused</h3></summary>
      <p className={rc.muted}>This list may be incomplete.</p>
      {refused.state === "loading" ? <Loading what="refused attempts" /> : null}
      {refused.state === "failed" ? <Failure error={refused.error} onRetry={refused.reload} /> : null}
      {refused.state === "ready" ? (
        refused.value.items.length ? (
          <>
            <div className={ws.scroll}>
              <table className={ws.table}>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Attempted</th>
                    <th scope="col">Why refused</th>
                    <th scope="col">Who</th>
                  </tr>
                </thead>
                <tbody>
                  {refused.value.items.map((r) => (
                    <tr key={r.id}>
                      <td>{fmtStamp(r.recordedAt)}</td>
                      <td>
                        {actionLabel(r.operation)}
                        {r.subject ? <span className={ws.sub}>{r.subject}</span> : null}
                      </td>
                      <td>{reasonLabel(r.reason)}</td>
                      <td>{who(r.actorKind, r.actorId)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={refused.value.page} totalPages={refused.value.totalPages} totalItems={refused.value.totalItems} onPage={setPage} />
          </>
        ) : (
          <p>Nothing has been refused.</p>
        )
      ) : null}
    </details>
  );
}
