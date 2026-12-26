import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import DrawPanel from "@/components/designVote/DrawPanel";
import styles from "@/components/designVote/designVote.module.css";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { chatAccessNotice } from "@/lib/chatAccessNotice";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { bookerTitle } from "@/lib/bookerTitle";
import { eligibleEntries } from "@/lib/designVote/draw";
import { designVoteContent, designVoteFlags } from "@/lib/designVote/flags";
import { designVoteResults, votersWhoFinished, type GroupResult, type StyleRow } from "@/lib/designVote/results";
import { readAllEntries, readAllPicks, readDraws } from "@/lib/designVote/store";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: bookerTitle("Design vote results"), robots: { index: false, follow: false } };

// The design vote's results, for admins only (anyone else gets "not found"). Style names are shown
// here and nowhere else. Counts only: no voter is named. The one place a person's details appear is
// the prize draw's record at the bottom: the two winning email addresses, once a draw has been made.

const people = (count: number) => `${count} ${count === 1 ? "voter" : "voters"}`;
const percent = (rate: number | null) => (rate === null ? "-" : `${Math.round(rate * 100)}%`);

function StyleTable({ rows }: { rows: StyleRow[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Style</th>
          <th>Wins</th>
          <th>Times shown</th>
          <th>Win rate</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.style}>
            <td>{row.style}</td>
            <td>{row.wins}</td>
            <td>{row.shown}</td>
            <td>{percent(row.rate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Group({ title, group, id }: { title: string; group: GroupResult; id: string }) {
  return (
    <section data-results-group={id}>
      <h2>{title}</h2>
      <p className={styles.hint}>
        {people(group.voters)}, {group.finishedAll} finished every screen, {group.picks} picks ({group.skips} skipped).
      </p>
      <h3>All screens together</h3>
      <StyleTable rows={group.overall} />
      {group.screens.map((screen) => (
        <div key={screen.id} data-results-screen={screen.id}>
          <h3>{screen.label}</h3>
          <p className={styles.hint}>
            Most common knockout winner: {screen.mostCommonWinner.length ? screen.mostCommonWinner.join(" and ") : "none yet"}
            {screen.winners.length ? ` (${screen.winners.map((row) => `${row.style}: ${row.voters}`).join(", ")})` : ""}. {people(screen.finished)} finished this screen.
          </p>
          <StyleTable rows={screen.styles} />
        </div>
      ))}
    </section>
  );
}

export default async function DesignVoteResultsPage() {
  const auth = await requireChatUser(undefined, undefined, { fresh: true });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/chat/login");
    const notice = chatAccessNotice(auth.status);
    return (
      <main>
        <h1>{notice.title}</h1>
        <p>{notice.body}</p>
      </main>
    );
  }
  if (auth.apiToken || auth.agent || !isChatAdmin(auth)) notFound();
  const db = createChatAdminClient();
  if (!db) notFound();
  const content = designVoteContent();
  const flags = designVoteFlags();
  const [picks, entries, draws] = await Promise.all([readAllPicks(db), readAllEntries(db), readDraws(db)]);
  const results = designVoteResults(content, picks);
  const eligible = eligibleEntries(entries, votersWhoFinished(content, picks)).length;
  const figures: Array<[number, string]> = [
    [results.all.voters, "voters"],
    [results.all.finishedAll, "finished every screen"],
    [results.members.voters, "signed-in members who voted"],
    [results.others.voters, "other voters"],
    [entries.length, "prize draw entries"],
    [eligible, "entries that can win (finished every screen)"],
  ];
  return (
    <main className={styles.page}>
      <div className={`${styles.wide} ${styles.results}`} data-design-vote-results>
        <h1 className={styles.title}>Design vote results</h1>
        <p className={styles.lede}>
          Voting is {flags.open ? "open" : "closed"}. The giveaway rules are {flags.rulesFinal ? "final" : "a draft, so the prize draw form is hidden from the public"}.
        </p>
        <ul className={styles.figures}>
          {figures.map(([value, label]) => (
            <li key={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </li>
          ))}
        </ul>
        <Group title="Everyone" group={results.all} id="all" />
        <Group title="Signed-in members" group={results.members} id="members" />
        <Group title="Everyone else" group={results.others} id="others" />
        <section data-results-draw>
          <h2>Prize draw</h2>
          <p className={styles.hint}>Two winners are chosen at random from the entries whose voter finished every screen. Every draw is recorded here. Nobody is emailed by this page.</p>
          {draws.map((draw) => (
            <div key={draw.number} data-draw-record={draw.number}>
              <h3>
                {draw.number === 1 ? "The draw" : `Draw ${draw.number} (done again)`}, {new Date(draw.at).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} Eastern
              </h3>
              <p>
                Winners: <span data-draw-winner>{draw.winners[0]}</span> and <span data-draw-winner>{draw.winners[1]}</span>
              </p>
              <p className={styles.hint}>
                Chosen from {draw.eligible} entries.{draw.reason ? ` Reason for drawing again: ${draw.reason}` : ""}
              </p>
            </div>
          ))}
          <DrawPanel drawn={draws.length > 0} eligible={eligible} />
        </section>
      </div>
    </main>
  );
}
