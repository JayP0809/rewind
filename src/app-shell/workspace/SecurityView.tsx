"use client";

// The signed-in workspace's security screen: the server's alerts about this workspace only.
// It never shows the demo's fictional ones.

import { useCallback, useMemo, useState } from "react";
import { fmtStamp } from "@/rewind/model/format";
import type { Names } from "@/rewind/plain/security";
import type { ApiFailure, Result } from "@/rewind/remote/client";
import { PERMISSION } from "@/rewind/remote/rules";
import type { SecurityAlert, ChosenResolution, ExportFormat, ExportKind } from "@/rewind/security/alerts";
import rc from "../recovery/RecoveryCenter.module.css";
import styles from "../security/Security.module.css";
import { download, ExportMenu, SecurityBoard, type AlertLink } from "../security/SecurityBoard";
import { Failure, Loading, useCatalog } from "./parts";
import { useRemote } from "./useRemote";
import ws from "./workspace.module.css";
import { useWorkspace } from "./WorkspaceGate";

export function SecurityView() {
  const { can } = useWorkspace();
  if (!can(PERMISSION.audit)) {
    return (
      <main className={ws.page}>
        <h1>Security</h1>
        <p>Your role does not include reading security alerts.</p>
      </main>
    );
  }
  return <Alerts />;
}

interface Loaded {
  open: SecurityAlert[];
  openTotal: number;
  closed: SecurityAlert[];
  checkedAt: string | null;
  checkFailed: boolean;
}

function linkFor(alert: SecurityAlert): AlertLink | null {
  const incident = alert.evidence.incidentRef;
  const entries = alert.evidence.transactions;
  if (typeof incident === "string") {
    return { href: `/app/workspace/recovery?incident=${encodeURIComponent(incident)}`, label: alert.rule === "DUPLICATE_ENTRY" ? "Open the fix" : "Open the report" };
  }
  const entry = Array.isArray(entries) ? entries[entries.length - 1] : undefined;
  return typeof entry === "string" ? { href: `/app/workspace/transactions?txn=${encodeURIComponent(entry)}`, label: "Open the entry" } : null;
}

function Alerts() {
  const { client, can, userId } = useWorkspace();
  const catalog = useCatalog();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);

  // Opening the page checks the records first, so what is listed is current.
  const load = useCallback(
    async (signal: AbortSignal): Promise<Result<Loaded>> => {
      const checked = await client.securityScan(signal);
      const [open, closed] = await Promise.all([client.securityAlerts({ status: "open", size: 100 }, signal), client.securityAlerts({ status: "resolved", size: 50 }, signal)]);
      if (!open.ok) return open;
      if (!closed.ok) return closed;
      return {
        ok: true,
        value: {
          open: open.value.items,
          openTotal: open.value.totalItems,
          closed: closed.value.items,
          checkedAt: checked.ok ? checked.value.lastCheckedAt : null,
          checkFailed: !checked.ok,
        },
      };
    },
    [client],
  );
  const alerts = useRemote(load);

  const names = useMemo<Names>(
    () => ({
      product: catalog.productName,
      place: (facility, zone) => `${catalog.facilityName(facility)}, ${catalog.areaName(facility, zone)}`,
      person: (id) => (id === userId ? "Your account" : "Another member"),
    }),
    [catalog, userId],
  );

  async function resolve(id: string, choice: ChosenResolution) {
    setBusy(true);
    setFailure(null);
    const result = await client.resolveAlert(id, choice);
    setBusy(false);
    if (!result.ok) setFailure(result.error);
    alerts.reload();
  }

  async function exportRecords(kind: ExportKind, format: ExportFormat) {
    setBusy(true);
    setFailure(null);
    setExportNote(null);
    const result = await client.securityExport(kind, format);
    setBusy(false);
    if (!result.ok) return setFailure(result.error);
    download(result.value);
    if (result.value.truncated) setExportNote(`Only the newest ${result.value.rows.toLocaleString("en-US")} rows were included.`);
  }

  const value = alerts.state === "ready" ? alerts.value : null;
  return (
    <main className={ws.page}>
      <div className={styles.head}>
        <h1>Security</h1>
        <div className={styles.headEnd}>
          {value?.checkedAt ? <span>Checked {fmtStamp(value.checkedAt)}</span> : null}
          {value ? (
            <button type="button" className={rc.ghost} disabled={busy || alerts.refreshing} onClick={alerts.reload}>
              {alerts.refreshing ? "Checking" : "Check again"}
            </button>
          ) : null}
          <ExportMenu busy={busy} onExport={(kind, format) => void exportRecords(kind, format)} />
        </div>
      </div>
      {failure ? <Failure error={failure} write /> : null}
      {exportNote ? <p className={styles.quiet} role="status">{exportNote}</p> : null}
      {alerts.state === "loading" ? <Loading what="security alerts" /> : null}
      {alerts.state === "failed" ? <Failure error={alerts.error} onRetry={alerts.reload} /> : null}
      {value ? (
        <SecurityBoard
          open={value.open}
          closed={value.closed}
          names={names}
          linkFor={linkFor}
          onResolve={can(PERMISSION.manageSecurity) ? (id, choice) => void resolve(id, choice) : null}
          permanent
          busy={busy}
          notice={
            <>
              {value.checkFailed ? <p className={styles.quiet} role="status">The records could not be checked just now. These are the alerts found earlier.</p> : null}
              {value.openTotal > value.open.length ? <p className={styles.quiet}>Showing the {value.open.length} most urgent of {value.openTotal} open alerts.</p> : null}
            </>
          }
        />
      ) : null}
    </main>
  );
}
