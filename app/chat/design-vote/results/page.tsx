import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import DrawPanel from "@/components/designVote/DrawPanel";
import styles from "@/components/designVote/designVote.module.css";
import { DESIGN_VOTE_CLOSES_AT } from "@/content/designVoteRules";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { chatAccessNotice } from "@/lib/chatAccessNotice";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { bookerTitle } from "@/lib/bookerTitle";
import { eligibleEntries, uniqueEntries } from "@/lib/designVote/draw";
import { designVoteContent, designVoteFlags } from "@/lib/designVote/flags";
import { designVoteInsights, type Matchup } from "@/lib/designVote/insights";
import { designVoteResults, votersWhoFinished, type GroupResult, type StyleRow } from "@/lib/designVote/results";
import { countOfferClicks, readAllEntries, readAllPicks, readComments, readDraws } from "@/lib/designVote/store";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: bookerTitle("Design vote results"), robots: { index: false, follow: false } };

// The design vote's results, for admins only (anyone else gets "not found"). Read-only, apart from
// the draw at the bottom. Counts and rates only: no voter is named. The one place a person's
// details appear is the prize draw's record: the two winning email addresses, once a draw has been
// made. The written answers are shown as plain text with nothing beside them.

const percent = (rate: number | null) => (rate === null ? "-" : `${Math.round(rate * 100)}%`);
const people = (count: number) => `${count} ${count === 1 ? "voter" : "voters"}`;
const seconds = (ms: number | null) => (ms === null ? "-" : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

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
            <td>
              {percent(row.rate)}
              <span className={styles.cellBar} style={{ width: `${Math.round((row.rate ?? 0) * 60)}px` }} />
            </td>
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

function Matchups({ rows, empty }: { rows: Matchup[]; empty: string }) {
  if (!rows.length) return <p className={styles.hint}>{empty}</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Match-up</th>
          <th>Split</th>
          <th>Decisions</th>
          <th>Median time</th>
          <th>Skipped</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.a}|${row.b}`}>
            <td>
              {row.a} against {row.b}
            </td>
            <td>
              {Math.round((row.aWins / row.decisions) * 100)} to {100 - Math.round((row.aWins / row.decisions) * 100)}
            </td>
            <td>{row.decisions}</td>
            <td>{seconds(row.medianMs)}</td>
            <td>{percent(row.skipRate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MiniBars({ values, labels }: { values: number[]; labels: string[] }) {
  const most = Math.max(1, ...values);
  return (
    <div className={styles.miniBars} role="img" aria-label={labels.map((label, index) => `${label}: ${values[index]}`).join(", ")}>
      {values.map((value, index) => (
        <span key={labels[index]} title={`${labels[index]}: ${value}`} style={{ height: `${Math.max(value ? 3 : 0, (value / most) * 100)}%` }} />
      ))}
    </div>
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
  const [picks, entries, draws, comments, clicks] = await Promise.all([readAllPicks(db), readAllEntries(db), readDraws(db), readComments(db), countOfferClicks(db)]);
  const results = designVoteResults(content, picks);
  const insights = designVoteInsights(content, picks, entries.length);
  const eligible = eligibleEntries(entries, votersWhoFinished(content, picks)).length;
  const figures: Array<[number | string, string]> = [
    [results.all.voters, "voters"],
    [results.all.finishedAll, "finished every screen"],
    [results.members.voters, "signed-in members who voted"],
    [results.others.voters, "other voters"],
    [entries.length, "prize draw entries"],
    [uniqueEntries(entries).length, "different email addresses entered"],
    [eligible, "addresses that can win (finished every screen)"],
    [comments.length, "written answers"],
    [clicks, "pressed Watch the video"],
    [seconds(insights.finishing.medianElapsedMs), "median time from first pick to last"],
    [seconds(insights.finishing.averageDecidingMs), "average time spent choosing"],
  ];
  const steps: Array<[string, number]> = [["Started", insights.dropOff.started], ...insights.dropOff.finishedScreen.map((count, index): [string, number] => [`Finished screen ${index + 1}`, count]), ["Entered the draw", insights.dropOff.entered]];
  const { consistency, agreement, sides, headToHead, overTime } = insights;
  return (
    <main className={styles.page}>
      <div className={`${styles.wide} ${styles.results}`} data-design-vote-results>
        <h1 className={styles.title}>Design vote results</h1>
        <p className={styles.lede}>
          Voting {flags.ended ? "has closed" : flags.open ? "is open" : "is not open yet"}. The giveaway rules are {flags.rulesFinal ? "final" : "a draft, so the prize draw form is hidden from the public"}.{" "}
          <a className={styles.link} href="/api/chat/design-vote/export" data-results-export>
            Download the tables as a CSV file
          </a>
        </p>
        <ul className={styles.figures}>
          {figures.map(([value, label]) => (
            <li key={label} data-figure={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </li>
          ))}
        </ul>

        <Group title="Everyone" group={results.all} id="all" />

        <section data-results-insights>
          <h2>Drop-off</h2>
          <table data-results-dropoff>
            <tbody>
              {steps.map(([label, count]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>{count}</td>
                  <td>
                    {percent(insights.dropOff.started ? count / insights.dropOff.started : null)}
                    <span className={styles.cellBar} style={{ width: `${insights.dropOff.started ? Math.round((count / insights.dropOff.started) * 120) : 0}px` }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2>How long choices took</h2>
          <table data-results-times>
            <thead>
              <tr>
                <th>Screen</th>
                <th>Timed picks</th>
                <th>Median</th>
                <th>90th percentile</th>
              </tr>
            </thead>
            <tbody>
              {insights.screens.map((screen) => (
                <tr key={screen.id}>
                  <td>{screen.label}</td>
                  <td>{screen.timed}</td>
                  <td>{seconds(screen.medianMs)}</td>
                  <td>{seconds(screen.p90Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2>Hardest choices</h2>
          <p className={styles.hint}>Match-ups where voters were most evenly split, with at least 10 decisions.</p>
          {insights.screens.map((screen) => (
            <div key={screen.id} data-results-hardest={screen.id}>
              <h3>{screen.label}</h3>
              <Matchups rows={screen.hardest} empty="Not enough decisions yet." />
            </div>
          ))}
          <h2>Easiest choices</h2>
          {insights.screens.map((screen) => (
            <div key={screen.id}>
              <h3>{screen.label}</h3>
              <Matchups rows={screen.easiest} empty="Not enough decisions yet." />
            </div>
          ))}

          <h2>Style against style</h2>
          <p className={styles.hint}>How often the style in the row was picked over the style in the column, all screens together.</p>
          <div className={styles.scroll}>
            <table className={styles.matrix} data-results-matrix>
              <thead>
                <tr>
                  <th />
                  {headToHead.styles.map((style) => (
                    <th key={style}>{style}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {headToHead.styles.map((style, row) => (
                  <tr key={style}>
                    <td>{style}</td>
                    {headToHead.cells[row].map((cell, column) => (
                      <td key={headToHead.styles[column]} title={cell ? `${cell.wins} of ${cell.decisions}` : ""} style={cell && cell.rate !== null ? { background: `rgba(127, 209, 163, ${(cell.rate * 0.55).toFixed(2)})` } : undefined}>
                        {cell ? percent(cell.rate) : ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Left against right</h2>
          <p className={styles.hint} data-results-sides>
            The design on the left was picked {sides.left} times and the one on the right {sides.right} times ({percent(sides.leftShare)} left). Close to 50% means the side made no difference.
          </p>

          <h2>By device</h2>
          {insights.devices.map((device) => (
            <div key={device.device} data-results-device={device.device}>
              <h3>
                {device.device === "unknown" ? "Not known" : device.device[0].toUpperCase() + device.device.slice(1)}: {people(device.voters)}, {device.picks} picks
              </h3>
              {device.picks > 0 && <StyleTable rows={device.styles} />}
            </div>
          ))}

          <h2>Votes over time</h2>
          <p className={styles.hint}>Picks a day (Eastern time).</p>
          <MiniBars values={overTime.byDay.map((row) => row.picks)} labels={overTime.byDay.map((row) => `${row.day}, ${people(row.voters)}`)} />
          <p className={styles.hint}>Picks an hour, from the first hour with a pick.</p>
          <MiniBars values={overTime.byHour.map((row) => row.picks)} labels={overTime.byHour.map((row) => row.hour)} />
          <p className={styles.hint}>Time of day, midnight to 11 PM Eastern.</p>
          <MiniBars values={overTime.hourOfDay} labels={overTime.hourOfDay.map((_, hour) => `${hour}:00`)} />

          <h2>Do favourites hang together?</h2>
          <p className={styles.hint} data-results-consistency>
            Of {people(consistency.voters)} with a favourite on every screen, {consistency.allSame} ({percent(consistency.voters ? consistency.allSame / consistency.voters : null)}) chose the same style every time and {consistency.someSame} ({percent(consistency.voters ? consistency.someSame / consistency.voters : null)}) chose the same style at least twice.
          </p>
          {consistency.trios.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Most common favourites, in screen order</th>
                  <th>Voters</th>
                </tr>
              </thead>
              <tbody>
                {consistency.trios.map((trio) => (
                  <tr key={trio.styles.join("|")}>
                    <td>{trio.styles.join(", ")}</td>
                    <td>{trio.voters}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2>Members and everyone else</h2>
          <p className={styles.hint} data-results-agreement>
            Favourites in common: {percent(agreement.overall)} (100% would mean both groups chose exactly alike).
          </p>
          <table>
            <thead>
              <tr>
                <th>Screen</th>
                <th>In common</th>
                <th>Members&apos; top</th>
                <th>Others&apos; top</th>
              </tr>
            </thead>
            <tbody>
              {agreement.screens.map((screen) => (
                <tr key={screen.id}>
                  <td>{screen.label}</td>
                  <td>{percent(screen.overlap)}</td>
                  <td>{screen.membersTop.join(", ") || "-"}</td>
                  <td>{screen.othersTop.join(", ") || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <Group title="Signed-in members" group={results.members} id="members" />
        <Group title="Everyone else" group={results.others} id="others" />

        <section data-results-comments>
          <h2>What made you choose the ones you did?</h2>
          {comments.length === 0 && <p className={styles.hint}>No answers yet.</p>}
          <ul className={styles.comments}>
            {comments.map((comment, index) => (
              <li key={`${comment.at}-${index}`}>{comment.body}</li>
            ))}
          </ul>
        </section>

        <section data-results-draw>
          <h2>Prize draw</h2>
          <p className={styles.hint}>Two winners are chosen at random from the entries whose voter finished every screen. An email address entered more than once counts once. Every draw is recorded here. Nobody is emailed by this page.</p>
          {draws.map((draw) => (
            <div key={draw.number} data-draw-record={draw.number}>
              <h3>
                {draw.number === 1 ? "The draw" : `Draw ${draw.number} (done again)`}, {new Date(draw.at).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} Eastern
              </h3>
              <p>
                Winners: <span data-draw-winner>{draw.winners[0]}</span> and <span data-draw-winner>{draw.winners[1]}</span>
              </p>
              <p className={styles.hint}>
                Chosen from {draw.eligible} addresses.{draw.reason ? ` Reason for drawing again: ${draw.reason}` : ""}
              </p>
            </div>
          ))}
          <DrawPanel drawn={draws.length > 0} eligible={eligible} closed={flags.ended} closesOn={new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "long", day: "numeric" }).format(new Date(DESIGN_VOTE_CLOSES_AT))} />
        </section>
      </div>
    </main>
  );
}
