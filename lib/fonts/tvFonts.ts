import localFont from "next/font/local";

// Rob Booker TV's fonts, loaded only by app/tv/layout.tsx. Served from files in this repo (as #364
// does for every font, so a build never talks to Google Fonts): the latin variable files Google
// Fonts serves for Bodoni Moda (opsz 6-96, weight 400-700) and Inter (weight 400-600).
// Latin only (the unicode-range below). Licences: bodoni-moda/OFL.txt, inter/OFL.txt.

export const tvSerif = localFont({
  src: [{ path: "./bodoni-moda/BodoniModa-var-latin.woff2", weight: "400 700", style: "normal" }],
  declarations: [
    { prop: "font-family", value: "Bodoni Moda" },
    { prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
  ],
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Didot", "Georgia", "serif"],
  variable: "--tv-serif",
});

export const tvSans = localFont({
  src: [{ path: "./inter/Inter-var-latin.woff2", weight: "400 600", style: "normal" }],
  declarations: [
    { prop: "font-family", value: "Inter" },
    { prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
  ],
  display: "swap",
  adjustFontFallback: false,
  fallback: ["system-ui", "-apple-system", "Segoe UI", "sans-serif"],
  variable: "--tv-sans",
});
