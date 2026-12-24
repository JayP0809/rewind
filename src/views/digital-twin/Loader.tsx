"use client";

import { HUB_NAME } from "@/rewind/model/fixtures";
import dynamic from "next/dynamic";
import { SceneLoading } from "@/views/shared/SceneLoading";

export const DigitalTwinLoader = dynamic(() => import("./DigitalTwin").then((m) => m.DigitalTwin), {
  ssr: false,
  loading: () => <SceneLoading>{`Loading the ${HUB_NAME} detailed 3D view`}</SceneLoading>,
});
