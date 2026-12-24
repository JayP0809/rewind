"use client";

import { HUB_NAME } from "@/rewind/model/fixtures";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CommandCenterLoader } from "@/views/command-center/Loader";
import { DigitalTwinLoader } from "@/views/digital-twin/Loader";
import { useLinks } from "@/views/shared/links";
import { WorldSelectionContext } from "@/views/shared/selection";
import { SessionContext, useSession, type DemoSession } from "@/views/shared/session";
import { HistoricalViewContext, type HistoricalView } from "@/views/shared/historical";
import { Icon } from "@/views/shared/Icon";
import { historicalState, resolveBoundary, type BoundarySpec } from "@/rewind/ledger/history";
import { fmtStamp } from "@/rewind/model/format";
import type { WorldView } from "@/rewind/session/params";
import { replaceQuery } from "@/lib/url";
import { useShellSlot } from "./AppShell";
import styles from "./AppShell.module.css";
import world from "./WorldWorkspace.module.css";

/**
 * Operations World keeps A and B as two subviews of one destination: explore
 * and act (command center) or monitor with overlays (digital twin). Only one
 * scene is mounted at a time; switching unmounts and disposes the other.
 */
const noop = () => {};

export function WorldWorkspace({ view, zone, object, at = null }: { view: WorldView; zone: string | null; object: string | null; at?: BoundarySpec | null }) {
  const setSlot = useShellSlot();
  // Context links, so a world opened in a simulation sandbox keeps the sandbox in every link.
  const links = useLinks();
  const live = useSession();
  // `?at=` shows the ledger cut at a past boundary. The views read a read-only session whose
  // actions do nothing, so a historical scene can never preview, approve or reset anything.
  const k = at ? resolveBoundary(live.state, at) : null;
  const historical = useMemo((): { session: DemoSession; view: HistoricalView } | null => {
    if (k === null || !at) return null;
    const state = historicalState(live.state, k);
    const label = k === 0 ? "at the opening balances, before any transaction" : `immediately after ${state.transactions.at(-1)!.id}`;
    return {
      session: { state, preview: null, error: null, isModified: false, startPreview: noop, cancelPreview: noop, apply: noop, reset: noop },
      view: {
        spec: at,
        label,
        at: state.now,
        liveHref: links.world({ view, object: undefined }),
        timeMachineHref: links.timeMachine({ at, facility: "rtm" }),
      },
    };
  }, [k, at, live.state, view, links]);
  const initial = object ?? zone;
  const [selected, setSelected] = useState<string | null>(initial);
  // A link from another workspace (or the browser history) sets the selection; view switches keep it.
  const [seen, setSeen] = useState(initial);
  if (initial !== seen) {
    setSeen(initial);
    setSelected(initial);
  }
  // The address follows the selection, so closing an inspector does not leave a link that selects it again.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    p.delete("zone");
    if (selected) p.set("object", selected);
    else p.delete("object");
    replaceQuery(p);
  }, [selected]);
  const isHistorical = historical !== null;
  const context = useMemo(() => ({ selected, setSelected }), [selected]);
  useEffect(() => {
    setSlot(
      <nav className={world.switch} aria-label="Operations World view">
        <Link data-hint="See the areas and the problem at a glance." href={links.world({ view: "command", object: selected ?? undefined, at: isHistorical ? at ?? undefined : undefined })} aria-current={view === "command" ? "page" : undefined}>
          <Icon name="grid" size={15} />
          <span data-long>Warehouse view</span>
          <span data-short>Warehouse</span>
        </Link>
        <Link data-hint="Walk the racks, docks and equipment in 3D." href={links.world({ view: "twin", object: selected ?? undefined, at: isHistorical ? at ?? undefined : undefined })} aria-current={view === "twin" ? "page" : undefined}>
          <Icon name="orbit" size={15} />
          <span data-long>Detailed 3D view</span>
          <span data-short>Detailed 3D</span>
        </Link>
        {!isHistorical ? (
          <Link data-hint="Follow one delivery through the warehouse, step by step." href={links.guide()} aria-current={undefined}>
            <Icon name="tour" size={15} />
            <span>Guided walk</span>
          </Link>
        ) : null}
      </nav>,
    );
    return () => setSlot(null);
  }, [setSlot, view, selected, isHistorical, at, links]);

  const scene = view === "twin" ? <DigitalTwinLoader key={`twin-${at}`} initialZone={initial} /> : <CommandCenterLoader key={`command-${at}`} initialZone={initial} />;
  return (
    <WorldSelectionContext.Provider value={context}>
      <div className={styles.fill}>
        {historical ? (
          <SessionContext.Provider value={historical.session}>
            <HistoricalViewContext.Provider value={historical.view}>
              <div className={world.historyFrame}>
              <div className={world.historyBar} role="status">
                <Icon name="history" size={16} />
                <p>
                  <b>A past moment, read-only.</b> {HUB_NAME} {historical.view.label}, {fmtStamp(historical.view.at)}.{" "}
                  <span className={world.longNote}>
                    Stock and incidents are rebuilt from the transaction history. People and vehicle movements are not shown because the history does not record them; parked trailers and the site are fixed scenery.
                  </span>
                </p>
                {historical.view.timeMachineHref ? <Link href={historical.view.timeMachineHref}>Open in the Time Machine</Link> : null}
                <Link href={historical.view.liveHref} className={world.liveLink}>
                  Return to live view
                </Link>
              </div>
              <div className={world.below}>{scene}</div>
              </div>
            </HistoricalViewContext.Provider>
          </SessionContext.Provider>
        ) : (
          at ? (
            <div className={world.historyFrame}>
              <p className={world.historyMissing} role="status">
                The requested historical state names a transaction that is not in this session&apos;s transaction history, so the live view is shown. Nothing was created.
              </p>
              <div className={world.below}>{scene}</div>
            </div>
          ) : (
            scene
          )
        )}
      </div>
    </WorldSelectionContext.Provider>
  );
}
