import { redirect } from "next/navigation";

// The design vote is public and lives at /design-vote. This address only sends people there.
export default function ChatDesignVotePage() {
  redirect("/design-vote");
}
