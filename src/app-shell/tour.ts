// Quick Tour: the four stages of the story, shown over the real pages. Each page's own primary button
// leads to the next stage, so the tour only says where you are. Nothing here changes any data.

export interface TourStep {
  key: "discover" | "understand" | "rewind" | "verify";
  label: string;
  /** One short sentence about this stage. */
  text: string;
  /** Where the stage happens. */
  href: string;
}

const INCIDENT = "INC-4471";

export const TOUR: readonly TourStep[] = [
  { key: "discover", label: "Discover", text: "The records and the shelf disagree.", href: "/app" },
  { key: "understand", label: "Understand", text: "One write-off was entered twice.", href: `/app/investigation?incident=${INCIDENT}&mode=investigate` },
  { key: "rewind", label: "Rewind", text: "One correcting entry fixes it. Nothing is deleted.", href: `/app/recovery?incident=${INCIDENT}` },
  { key: "verify", label: "Verify", text: "Fixed, checked, and the history is intact.", href: `/app/recovery?incident=${INCIDENT}` },
];

/**
 * The stage a page belongs to, or -1 when the page is off the path. Once the incident is fixed, the
 * pages that show the result are the last stage.
 */
export function stageFor(pathname: string, fixed: boolean): number {
  if (pathname === "/app") return fixed ? 3 : 0;
  if (pathname.startsWith("/app/investigation")) return 1;
  if (pathname.startsWith("/app/recovery")) return fixed ? 3 : 2;
  return -1;
}

// Whether the tour is on lives in sessionStorage, so a reload keeps it and closing the tab ends it.
const KEY = "rewind.tour";
const listeners = new Set<() => void>();

export function tourIsOn(): boolean {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

export function setTour(on: boolean): void {
  try {
    if (on) window.sessionStorage.setItem(KEY, "on");
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the tour simply does not persist across a reload.
  }
  listeners.forEach((l) => l());
}

export function subscribeTour(l: () => void): () => void {
  listeners.add(l);
  window.addEventListener("storage", l);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", l);
  };
}
