// Replaces the page URL's query without adding a history entry, keeping the
// simulation context (`sim`) when present so a sandbox view never turns into
// the primary view on reload.
export function replaceQuery(params: URLSearchParams) {
  const sim = new URLSearchParams(window.location.search).get("sim");
  if (sim !== null) params.set("sim", sim);
  const s = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${s ? `?${s}` : ""}`);
}
