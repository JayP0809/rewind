import { Bricolage_Grotesque, Instrument_Sans } from "next/font/google";

// The application's type pairing.
const display = Bricolage_Grotesque({
  variable: "--rw-font-display",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
});

const ui = Instrument_Sans({
  variable: "--rw-font-ui",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const appFontVars = `${display.variable} ${ui.variable}`;
