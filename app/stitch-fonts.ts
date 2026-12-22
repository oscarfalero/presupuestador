import { Instrument_Sans, JetBrains_Mono, Space_Grotesk } from "next/font/google";

const display = Space_Grotesk({ subsets: ["latin"], variable: "--stitch-display" });
const body = Instrument_Sans({ subsets: ["latin"], variable: "--stitch-body" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--stitch-mono" });

export const stitchFonts = `${display.variable} ${body.variable} ${mono.variable}`;
