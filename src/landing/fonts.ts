import { Instrument_Sans } from "next/font/google";

// Instrument Sans, loaded with its width axis so landing headlines can use it condensed.
const landing = Instrument_Sans({ variable: "--lp-font", subsets: ["latin"], axes: ["wdth"], display: "swap" });

export const landingFontVar = landing.variable;
