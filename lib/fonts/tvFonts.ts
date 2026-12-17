import localFont from "next/font/local";

// Rob Booker TV's fonts, loaded only by app/tv/layout.tsx. Served from files in this repo (as #364
// does for every font, so a build never talks to Google Fonts): the latin variable files Google
// Fonts serves for Bodoni Moda (opsz 6-96, weight 400-700) and Inter (weight 400-600).
// Latin only (the unicode-range below). Licences: bodoni-moda/OFL.txt, inter/OFL.txt, fraunces/OFL.txt.
// 12-17: Rob picked Fraunces SemiBold for the titles (Bodoni's hairlines vanished over bright
// pictures); Bodoni Moda now draws only the RBTV logo.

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

export const tvDisplay = localFont({
  src: [{ path: "./fraunces/Fraunces-var-latin.woff2", weight: "100 900", style: "normal" }],
  declarations: [
    { prop: "font-family", value: "Fraunces" },
    { prop: "unicode-range", value: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
  ],
  display: "swap",
  adjustFontFallback: false,
  fallback: ["Georgia", "serif"],
  variable: "--tv-fraunces",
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
