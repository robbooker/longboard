"use client";
import { useEffect, useState, type ReactNode } from "react";
import type { Postcard } from "@/lib/postcards/card";
import { cardLoader } from "@/lib/postcards/loader";
import { RoomPostcard } from "./RoomPostcard";

const { load } = cardLoader<Postcard>("/api/chat/short-seller-postcards");
export function ShortSellerPostcard({
  messageId,
  createdAt,
  fallback,
}: {
  messageId: string;
  createdAt: string;
  fallback: ReactNode;
}) {
  const [card, setCard] = useState<Postcard | null>(null);
  useEffect(() => {
    let live = true;
    load(messageId, () => live).then((value) => live && setCard(value));
    return () => {
      live = false;
    };
  }, [messageId]);
  return card ? <RoomPostcard card={card} createdAt={createdAt} /> : <>{fallback}</>;
}
