import type { Metadata } from "next";
import { Cinematic } from "@/landing/Cinematic";
import { landingFontVar } from "@/landing/fonts";
import { appFontVars } from "./app-fonts";

export const metadata: Metadata = {
  title: "Rewind",
  description: "Rewind is the undo button for warehouse stock records.",
};

// The public landing page. The application itself is under /app.
export default function Home() {
  return (
    <div className={`${appFontVars} ${landingFontVar} flex flex-col flex-1`}>
      <Cinematic bare instant />
    </div>
  );
}
