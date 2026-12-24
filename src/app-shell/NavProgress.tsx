"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import styles from "./NavProgress.module.css";

/**
 * A thin Soft Sage bar along the top edge while a page change is in flight.
 *
 * It starts when an ordinary link to another address of this site is pressed and finishes when the address
 * changes. A page that answers within the grace period never shows it, so quick changes do not flicker.
 * Pressing a link that goes nowhere new does nothing, and a failsafe ends the bar if a change never arrives.
 * It only draws a bar: nothing is delayed, blocked or intercepted.
 */
const GRACE_MS = 90;
const FAILSAFE_MS = 8000;

type Phase = "idle" | "loading" | "done";

function Bar() {
  const path = usePathname();
  const search = useSearchParams().toString();
  const here = `${path}?${search}`;
  const [phase, setPhase] = useState<Phase>("idle");
  const started = useRef<string | null>(null);
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  // The address changed: the page arrived.
  useEffect(() => {
    if (started.current === null || started.current === here) return;
    started.current = null;
    clear();
    setPhase((p) => (p === "loading" ? "done" : "idle"));
    timers.current.push(window.setTimeout(() => setPhase("idle"), 450));
  }, [here]);

  useEffect(() => {
    const begin = () => {
      clear();
      started.current = here;
      timers.current.push(window.setTimeout(() => setPhase("loading"), GRACE_MS));
      timers.current.push(
        window.setTimeout(() => {
          started.current = null;
          setPhase("idle");
        }, FAILSAFE_MS),
      );
    };
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      // Compared the way `here` is built, so encoding differences and a bare #anchor never count as a new page.
      if (`${url.pathname}?${new URLSearchParams(url.search).toString()}` === here) return;
      begin();
    };
    const onPop = () => begin();
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
    };
  }, [here]);

  useEffect(() => () => clear(), []);

  return <div className={styles.bar} data-phase={phase} aria-hidden="true" />;
}

export function NavProgress() {
  // Reading the query needs a boundary on statically built pages such as the landing page.
  return (
    <Suspense fallback={null}>
      <Bar />
    </Suspense>
  );
}
