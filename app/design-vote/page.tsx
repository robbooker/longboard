import type { Metadata } from "next";
import DesignVote from "@/components/designVote/DesignVote";
import { designVoteFlags } from "@/lib/designVote/flags";
import { designVoteViewer } from "@/lib/designVote/server";
import styles from "@/components/designVote/designVote.module.css";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Design vote - Rob Booker", robots: { index: false, follow: false } };

// The public design vote. No sign-in. While DESIGN_VOTE_OPEN is false visitors get the "not open
// yet" page and admins (signed in to the chat) get the working vote, so it can be tried first.
// This page sends the browser no designs at all: the voting screen asks /api/design-vote/state,
// which hands out ids and pictures only. Not linked from anywhere on purpose.
export default async function DesignVotePage() {
  const flags = designVoteFlags();
  const admin = flags.open ? false : (await designVoteViewer()).admin;
  if (!flags.open && !admin)
    return (
      <main className={styles.page}>
        <div className={styles.column}>
          <h1 className={styles.title}>Voting is not open yet</h1>
          <p className={styles.lede}>Thanks for stopping by. The design vote has not started. Please come back soon.</p>
        </div>
      </main>
    );
  return (
    <main className={styles.page}>
      <div className={styles.wide}>
        {!flags.open && <p className={styles.note}>Admin preview: voting is closed to everyone else.</p>}
        <DesignVote />
      </div>
    </main>
  );
}
