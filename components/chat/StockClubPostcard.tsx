import styles from "./StockClubPostcard.module.css";
import type { Postcard } from "@/lib/club/postcards/cards";
import { RoomPostcard } from "./RoomPostcard";

export function StockClubPostcard(props: { card: Postcard; createdAt: string }) {
  return <RoomPostcard {...props} club={styles.club} />;
}
