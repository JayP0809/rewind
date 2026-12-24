"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Icon } from "@/views/shared/Icon";
import { useSession } from "@/views/shared/session";
import { incidentStatus } from "@/rewind/model/engine";
import { SCENARIO_INCIDENT_ID } from "@/rewind/model/fixtures";
import { setTour, stageFor, subscribeTour, TOUR, tourIsOn } from "./tour";
import styles from "./TourBar.module.css";

/**
 * The optional Quick Tour, shown only after the visitor starts it: the four stages and where this page sits.
 * The page's own primary button is the way forward, so the bar has no competing "Next".
 */
export function TourBar() {
  const on = useSyncExternalStore(subscribeTour, tourIsOn, () => false);
  const pathname = usePathname();
  const router = useRouter();
  const session = useSession();
  const [asking, setAsking] = useState(false);
  if (!on || pathname.startsWith("/app/workspace")) return null;

  const incident = session.state.incidents.find((i) => i.id === SCENARIO_INCIDENT_ID);
  const fixed = incident ? incidentStatus(session.state, incident) !== "open" : false;
  const at = stageFor(pathname, fixed);

  return (
    <div className={styles.bar} role="region" aria-label="Quick Tour">
      <ol className={styles.stages}>
        {TOUR.map((s, i) => {
          const done = fixed ? i <= 3 && i !== at : i < at;
          const inner = (
            <>
              <span className={styles.mark} aria-hidden="true">
                {done ? <Icon name="check" size={12} /> : i + 1}
              </span>
              {s.label}
            </>
          );
          return (
            <li key={s.key} data-current={i === at || undefined}>
              {/* There is nothing to verify until the fix has been approved. */}
              {s.key === "verify" && !fixed ? (
                <span>{inner}</span>
              ) : (
                <Link href={s.href} aria-current={i === at ? "step" : undefined}>
                  {inner}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      <p>{at < 0 ? "Pick a stage to return to the story." : TOUR[at]!.text}</p>
      {fixed ? (
        <button
          type="button"
          className={styles.ghost}
          data-hint="Puts the demo back to the start."
          onClick={() => {
            if (!asking) return setAsking(true);
            setAsking(false);
            session.reset();
            router.push("/app");
          }}
          onBlur={() => setAsking(false)}
        >
          <Icon name="reset" size={14} /> {asking ? "Reset and replay?" : "Replay"}
        </button>
      ) : null}
      <button type="button" className={styles.ghost} onClick={() => setTour(false)} data-hint="Close the tour. Nothing is lost.">
        Exit tour
      </button>
    </div>
  );
}
