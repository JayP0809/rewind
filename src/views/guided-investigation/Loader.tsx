"use client";

import dynamic from "next/dynamic";
import { SceneLoading } from "@/views/shared/SceneLoading";

export const GuidedLoader = dynamic(() => import("./Guided").then((m) => m.Guided), {
  ssr: false,
  loading: () => <SceneLoading>Preparing the guided investigation</SceneLoading>,
});
