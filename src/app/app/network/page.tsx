import type { Metadata } from "next";
import { GeoNetwork } from "@/views/geographic-network/GeoNetwork";
import { parseNetworkParams, type SearchParams } from "@/rewind/session/params";

export const metadata: Metadata = { title: "Network | Rewind" };

export default async function NetworkPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { facility } = parseNetworkParams(await searchParams);
  return <GeoNetwork key={facility ?? "all"} initialFacility={facility} />;
}
