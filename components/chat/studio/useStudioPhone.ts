"use client";
// Tracks phone viewports using the existing STAGE_PHONE_QUERY from lib/chatStageLive.ts.
import { useEffect, useState } from "react";
import { STAGE_PHONE_QUERY } from "@/lib/chatStageLive";

export function useStudioPhone(): boolean {
  const [phone, setPhone] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia(STAGE_PHONE_QUERY);
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return phone;
}
