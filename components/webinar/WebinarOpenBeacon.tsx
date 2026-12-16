"use client";

import { useEffect, useRef } from "react";

/**
 * Tells the server, once, that the briefing page was opened with the person's own link (page
 * opens, visits and email clicks for the admin page). Fire and forget after the page has loaded,
 * so it never slows the page; link checkers that do not run scripts count nothing.
 */
export default function WebinarOpenBeacon() {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void fetch("/api/webinar/watch/open", { method: "POST", keepalive: true, cache: "no-store" }).catch(() => {});
  }, []);
  return null;
}
