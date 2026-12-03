"use client";
import { useEffect } from "react";
import { noteFeature } from "@/lib/chatUsage";
import type { ChatUsageFeatureKey } from "@/lib/chatUsageKeys";

/** Tiny client helper for server-rendered chat subpages (Calendar, Short Selling News, Developers). */
export default function ChatUsageBeacon({ feature }: { feature: ChatUsageFeatureKey }) {
  useEffect(() => {
    noteFeature(feature);
  }, [feature]);
  return null;
}
