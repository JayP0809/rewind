"use client";

import { HUB_NAME } from "@/rewind/model/fixtures";
import dynamic from "next/dynamic";
import { SceneLoading } from "@/views/shared/SceneLoading";

// Client-only: the scene needs WebGL, window and layout measurements.
export const CommandCenterLoader = dynamic(
  () => import("./CommandCenter").then((m) => m.CommandCenter),
  {
    ssr: false,
    loading: () => <SceneLoading>{`Building the ${HUB_NAME} scene`}</SceneLoading>,
  },
);
