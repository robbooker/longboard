"use client";

import { useEffect, useState, type ComponentType } from "react";
import type { BigNewsProps } from "./BigNews";
// The card's styles come with the page. Fetched later on their own, they arrive while a member may be
// typing, and letters typed until they were in went missing.
import "./BigNews.module.css";

/** Mounts the big news card a moment after the chat has started, so it never delays the chat itself. */
export function BigNewsLater(props: BigNewsProps) {
  const [Card, setCard] = useState<ComponentType<BigNewsProps> | null>(null);
  useEffect(() => {
    let gone = false;
    const timer = setTimeout(() => {
      import("./BigNews").then(
        (loaded) => {
          if (!gone) setCard(() => loaded.BigNews);
        },
        () => {},
      );
    }, 1500);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, []);
  return Card ? <Card {...props} /> : null;
}
