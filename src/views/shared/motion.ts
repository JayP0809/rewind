// Pure reduced-motion decision, shared by the React hook and its tests.
//
// The browser preference always wins. `?motion=reduced` is a verification aid
// that forces the reduced path for one page load only: it lives in the URL,
// is never written to storage, and cannot switch reduced motion off.

export function prefersReducedMotion(mediaMatches: boolean, search: string): boolean {
  return mediaMatches || new URLSearchParams(search).get("motion") === "reduced";
}
