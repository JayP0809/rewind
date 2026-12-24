"use client";

import { useCallback, useEffect, useState } from "react";
import type { ApiFailure, Result } from "@/rewind/remote/client";

export type Remote<T> = { state: "loading" } | { state: "failed"; error: ApiFailure } | { state: "ready"; value: T };

/**
 * One server read. `load` must be memoised: when it changes, the previous answer is no longer
 * shown (it described something else) and the previous request is abandoned. `reload` asks the
 * same question again and keeps a good answer on screen meanwhile, marked `refreshing`, so a
 * refresh never tears down what surrounds it.
 */
export function useRemote<T>(load: (signal: AbortSignal) => Promise<Result<T>>): Remote<T> & { reload: () => void; refreshing: boolean } {
  const [held, setHeld] = useState<{ load: typeof load; turn: number; result: Result<T> } | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then((result) => {
      if (!controller.signal.aborted) setHeld({ load, turn, result });
    });
    return () => controller.abort();
  }, [load, turn]);
  const reload = useCallback(() => {
    setHeld((h) => (h?.result.ok ? h : null));
    setTurn((n) => n + 1);
  }, []);
  if (!held || held.load !== load) return { state: "loading", reload, refreshing: false };
  const refreshing = held.turn !== turn;
  return held.result.ok ? { state: "ready", value: held.result.value, reload, refreshing } : { state: "failed", error: held.result.error, reload, refreshing };
}
