import type { Metadata, Viewport } from "next";
import { tvDisplay, tvSans, tvSerif } from "@/lib/fonts/tvFonts";
import { TV_ORIGIN } from "@/lib/tv/host";

// Rob Booker TV (tv.robbooker.com, also at /tv). Its own fonts and addresses; open to search engines.
export const metadata: Metadata = {
  metadataBase: new URL(TV_ORIGIN),
  applicationName: "Rob Booker TV",
  robots: { index: true, follow: true },
};

export const viewport: Viewport = { themeColor: "#121613", colorScheme: "dark" };

export default function TvLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${tvSerif.variable} ${tvDisplay.variable} ${tvSans.variable}`}>{children}</div>;
}
