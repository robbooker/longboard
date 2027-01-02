"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import Script from "next/script";

/**
 * Google Analytics. Visits and events queue from the start; only Google's own file waits.
 * In the chat it loads once the page has finished loading, so it never holds up sending a
 * message on a phone. Every other page (the webinar sign-ups among them) loads it at once.
 */
export default function GoogleTag({ gaId }: { gaId: string }) {
  const path = usePathname() ?? "";
  // Settled by the page that opened; moving to another page must not load it a second time.
  const [late] = useState(path === "/chat" || path.startsWith("/chat/"));
  return (
    <>
      <Script id="_next-ga-init">
        {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaId}');`}
      </Script>
      <Script
        id="_next-ga"
        src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
        strategy={late ? "lazyOnload" : "afterInteractive"}
      />
    </>
  );
}
