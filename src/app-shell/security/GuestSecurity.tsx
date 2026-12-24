"use client";

// The demo's security screen: fictional records only, in this browser. It never calls the server.

import { useMemo } from "react";
import { APP_LINKS } from "@/views/shared/links";
import { areaNameById, productNameOf } from "@/rewind/plain/labels";
import type { Names } from "@/rewind/plain/security";
import type { SecurityAlert } from "@/rewind/security/alerts";
import { guestAlerts, guestExport } from "@/rewind/security/guest";
import { useGuestResolutions } from "@/rewind/security/store";
import { useAppSession } from "@/rewind/session/store";
import ws from "../workspace/workspace.module.css";
import styles from "./Security.module.css";
import { download, ExportMenu, SecurityBoard, type AlertLink } from "./SecurityBoard";

function linkFor(alert: SecurityAlert): AlertLink | null {
  const incident = alert.evidence.incidentRef;
  return alert.rule === "DUPLICATE_ENTRY" && typeof incident === "string" ? { href: APP_LINKS.recovery({ incident })!, label: "Open the fix" } : null;
}

export function GuestSecurity() {
  const { state, recoveries } = useAppSession();
  const { resolutions, resolve } = useGuestResolutions();
  const alerts = useMemo(() => guestAlerts(state, resolutions), [state, resolutions]);
  const names = useMemo<Names>(
    () => ({
      product: productNameOf,
      place: (facility, zone) => `${state.facilities.find((f) => f.id === facility)?.name ?? facility}, ${areaNameById(state, zone)}`,
      person: () => "A demo team member",
    }),
    [state],
  );

  return (
    <main className={ws.page}>
      <div className={styles.head}>
        <h1>Security</h1>
        <span className={styles.chip}>Fictional incidents</span>
        <div className={styles.headEnd}>
          <ExportMenu onExport={(kind, format) => download(guestExport(kind, format, alerts, recoveries, resolutions))} />
        </div>
      </div>
      <SecurityBoard
        open={alerts.filter((a) => a.status === "open")}
        closed={alerts.filter((a) => a.status === "resolved")}
        names={names}
        linkFor={linkFor}
        onResolve={resolve}
        permanent={false}
      />
    </main>
  );
}
