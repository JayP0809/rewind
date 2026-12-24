"use client";

import Link from "next/link";
import { useSyncExternalStore, type ReactNode } from "react";
import { RewindMark } from "@/components/brand/RewindMark";
import { useStudyTheme, type StudyTheme } from "@/lib/prefs";
import { Icon } from "@/views/shared/Icon";
import { webglAvailable } from "@/views/shared/webgl";
import { NavProgress } from "@/app-shell/NavProgress";
import { readAccountConfig } from "@/rewind/account/config";
import tokens from "@/views/shared/tokens.module.css";
import styles from "./kit.module.css";

const REDUCE = "(prefers-reduced-motion: reduce)";
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia(REDUCE);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => window.matchMedia(REDUCE).matches,
    () => false,
  );
}

/** Null until the browser has been asked; checked once, because every check creates a canvas. */
let webgl: boolean | null = null;
export function useWebgl(): boolean | null {
  return useSyncExternalStore(
    () => () => {},
    () => (webgl ??= webglAvailable()),
    () => null,
  );
}

/** The page frame every concept shares: theme, brand and theme switch. Everything else is the concept's own. */
export function Frame({
  children,
  extra,
  overlay = false,
  sticky = false,
  bare = false,
  instant = false,
  letter,
}: {
  children: (theme: StudyTheme) => ReactNode;
  extra?: ReactNode;
  /** The header floats over the first screen instead of taking its own row. */
  overlay?: boolean;
  sticky?: boolean;
  /** Without the gallery's own way back, as a visitor would see it. */
  bare?: boolean;
  /** The page renders on the server and shows at once; the caller sets the theme before first paint. */
  instant?: boolean;
  letter?: string;
}) {
  const [theme, setTheme] = useStudyTheme();
  // The server cannot know the theme, so the page stays hidden until the browser does: no light flash.
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const ready = instant || hydrated;
  return (
    <div className={`${tokens.root} ${styles.page}`} data-theme={theme} data-ready={ready} data-landing={instant || undefined} suppressHydrationWarning>
      <NavProgress />
      <header className={styles.header} data-overlay={overlay} data-sticky={sticky}>
        <Link href="/" className={styles.brand} aria-label="Rewind home">
          <RewindMark size={instant ? 48 : 30} />
          Rewind
        </Link>
        <div className={styles.tools}>
          {extra}
          <button
            type="button"
            className={styles.icon}
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
          >
            {/* Both are drawn and the page's theme chooses one, so the icon is right before any script runs. */}
            <span className={styles.toDark}>
              <Icon name="moon" size={18} />
            </span>
            <span className={styles.toLight}>
              <Icon name="sun" size={18} />
            </span>
          </button>
        </div>
      </header>
      {ready ? children(theme) : null}
      {bare ? null : (
        <Link href="/explore/landing" className={styles.back}>
          <Icon name="prev" size={14} />
          {letter ? `Concept ${letter}` : "Concepts"}
        </Link>
      )}
    </div>
  );
}

export function TryDemo({ small = false }: { small?: boolean }) {
  return (
    <Link href="/app" className={styles.primary} data-small={small}>
      Try Demo
    </Link>
  );
}

/** NEXT_PUBLIC values must be written out literally for the build to inline them. */
const signInAvailable = readAccountConfig({ publishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, apiUrl: process.env.NEXT_PUBLIC_REWIND_API_URL }).signInAvailable;

/** One primary action and an optional sign-in. Sign-in happens in the application, which has the real provider. */
export function Actions({ center = false }: { center?: boolean }) {
  return (
    <div className={styles.actions} data-center={center}>
      <TryDemo />
      {/* A copy of Rewind without sign-in configured (a guest-only deployment) offers no sign-in that leads nowhere. */}
      {signInAvailable ? (
        <Link href="/app/workspace" className={styles.signin}>
          Sign in with Google
        </Link>
      ) : null}
    </div>
  );
}
