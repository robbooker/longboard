import { redirect } from "next/navigation";

// The old Alpaca order screen is retired: it could send the same order twice. Members trade through
// the Trading Desk, which opens inside the chat. Signed-out visitors never get here: middleware.ts
// sends them to sign in first.
export default function RetiredAlpacaPage(): never {
  redirect("/chat");
}
