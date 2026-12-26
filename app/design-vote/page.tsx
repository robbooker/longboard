import type { Metadata } from "next";
import DesignVote from "@/components/designVote/DesignVote";
import styles from "@/components/designVote/designVote.module.css";
import { designVoteFlags } from "@/lib/designVote/flags";
import { designVoteViewer } from "@/lib/designVote/server";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Help pick the new look of the Booker App", robots: { index: false, follow: false } };

// The public design vote. No sign-in.
//  - Past the closing time (content/designVoteRules.ts) everyone sees "Voting has closed. Thank you."
//  - While DESIGN_VOTE_OPEN is false visitors get "not open yet" and admins (signed in) get a working
//    preview that saves nothing ("Preview, not saved", shown by the voting screen).
// This page sends the browser no designs at all: the voting screen asks /api/design-vote/state,
// which hands out ids and pictures only. Not linked from anywhere in the app on purpose.
export default async function DesignVotePage() {
  const flags = designVoteFlags();
  const message = flags.ended
    ? { title: "Voting has closed. Thank you.", body: "" }
    : !flags.open && !(await designVoteViewer()).admin
      ? { title: "Voting is not open yet", body: "Thanks for stopping by. The design vote has not started. Please come back soon." }
      : null;
  return (
    <main className={styles.page}>
      {message ? (
        <div className={styles.column} data-design-vote-closed>
          <h1 className={styles.title}>{message.title}</h1>
          {message.body && <p className={styles.lede}>{message.body}</p>}
        </div>
      ) : (
        <div className={styles.wide}>
          <DesignVote />
        </div>
      )}
    </main>
  );
}
