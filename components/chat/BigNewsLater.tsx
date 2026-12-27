"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { BigNewsProps } from "./BigNews";

// No card, and no error, when its code cannot be downloaded.
const none = () => null;
const load = () => import("./BigNews").then((m) => ({ default: m.BigNews }), () => ({ default: none }));
const BigNews = dynamic<BigNewsProps>(load, { ssr: false });

/** The news card, fetched and drawn only once the chat has started, so it never takes part in the page's first render. */
export function BigNewsLater(props: BigNewsProps) {
  const [started, setStarted] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setStarted(true), 1500);
    return () => clearTimeout(timer);
  }, []);
  return started ? <BigNews {...props} /> : null;
}
