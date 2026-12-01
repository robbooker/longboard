import localFont from "next/font/local";
import "./fallbacks.css";

// Reuses the local Fraunces and IBM Plex Sans variable font files already in lib/fonts/ (no new font files).
export const ssnHead = localFont({
  src: [{ path: "./fraunces/Fraunces-var-latin.woff2", weight: "100 900", style: "normal" }],
  declarations: [
    { prop: "font-family", value: "Fraunces" },
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  display: "swap",
  adjustFontFallback: false,
  fallback: ["'Fraunces Fallback'", "Georgia", "serif"],
  variable: "--ssn-head",
});

export const ssnUi = localFont({
  src: [{ path: "./ibm-plex-sans/IBMPlexSans-var-latin.woff2", weight: "400 700", style: "normal" }],
  declarations: [
    { prop: "font-family", value: "IBM Plex Sans" },
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  display: "swap",
  adjustFontFallback: false,
  fallback: ["'IBM Plex Sans Fallback'", "system-ui", "sans-serif"],
  variable: "--ssn-ui",
});
