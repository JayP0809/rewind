"use client";

import { useSyncExternalStore } from "react";
import { prefersReducedMotion } from "./motion";

const QUERY = "(prefers-reduced-motion: reduce)";

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(QUERY);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    // `?motion=reduced` forces the reduced path for verification where the
    // browser setting cannot be emulated.
    () => prefersReducedMotion(window.matchMedia(QUERY).matches, window.location.search),
    () => false,
  );
}

let webglCache: "webgl" | "fallback" | null = null;

function detectWebgl(): "webgl" | "fallback" {
  // Probed once per page load; creating a context on every render would exhaust the browser's limit.
  if (webglCache === null) {
    try {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl2") || c.getContext("webgl");
      webglCache = gl ? "webgl" : "fallback";
      (gl as WebGLRenderingContext | null)?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      webglCache = "fallback";
    }
  }
  if (new URLSearchParams(window.location.search).get("renderer") === "svg") return "fallback";
  return webglCache;
}

/** "fallback" on the server, without WebGL, or with `?renderer=svg`. */
export function useWebglChoice(): "webgl" | "fallback" {
  return useSyncExternalStore(() => () => {}, detectWebgl, () => "fallback");
}
