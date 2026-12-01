import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { allowedChatRooms } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import {
  formatOccurrenceCentral,
  formatSeriesSchedulePlain,
  generateRoomIcs,
  listNextOccurrences,
  roomCalendarLinks,
} from "@/lib/webinarCalendar/ics";
import { loadMemberWebinarSchedule } from "@/lib/webinarCalendar/load";
import { STAGE_ROOM_OPTIONS } from "@/lib/webinarCalendar/validate";
import styles from "./WebinarCalendar.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Webinar calendar · Rob Booker Chat",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function ChatWebinarCalendarPage() {
  const auth = await requireChatUser();
  if (!auth.ok) redirect("/chat/login");

  const allowedSet = new Set<string>(allowedChatRooms(auth.access));
  const allowedStageRooms = STAGE_ROOM_OPTIONS.filter((room) => allowedSet.has(room.slug));
  const loaded = await loadMemberWebinarSchedule(allowedStageRooms.map((r) => r.slug));

  const now = new Date();
  const roomCards = loaded.ok
    ? allowedStageRooms
        .map((room) => {
          const roomSeries = loaded.data.series.filter(
            (s) => s.room_slug === room.slug && s.active,
          );
          const roomDates = loaded.data.dates.filter((d) => d.room_slug === room.slug);
          // Only list a room if its feed actually has something scheduled.
          const hasFeed =
            generateRoomIcs({
              roomSlug: room.slug,
              roomLabel: room.label,
              series: roomSeries,
              dates: roomDates,
              now,
            }) !== null;
          if (!hasFeed) return null;

          const nextDates = listNextOccurrences({
            roomSlug: room.slug,
            series: roomSeries,
            dates: roomDates,
            now,
            count: 3,
          });
          const links = roomCalendarLinks(room.slug);
          return {
            slug: room.slug,
            label: room.label,
            series: roomSeries,
            nextDates,
            links,
          };
        })
        .filter((card): card is NonNullable<typeof card> => card !== null)
    : [];

  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <p className={styles.back}>
          <Link href="/chat">← Back to chat</Link>
        </p>

        <header className={styles.header}>
          <h1 className={styles.title}>Webinar calendar</h1>
          <p className={styles.lede}>
            Add your webinar rooms to Apple Calendar, Outlook or Google Calendar and get a reminder
            10 minutes before each session starts. Times below are shown in US Central time — your
            calendar app will convert them to your local time automatically.
          </p>
        </header>

        {!loaded.ok ? (
          <section className={styles.empty}>
            <h2>Calendar temporarily unavailable</h2>
            <p>Please refresh this page in a moment to view your webinar schedule.</p>
          </section>
        ) : roomCards.length === 0 ? (
          <section className={styles.empty}>
            <h2>No webinars scheduled yet</h2>
            <p>
              When webinars are scheduled for your rooms, their dates and calendar links will appear
              here.
            </p>
          </section>
        ) : (
          <div className={styles.cards}>
            {roomCards.map((card) => (
              <section
                key={card.slug}
                className={styles.card}
                data-calendar-room={card.slug}
                aria-labelledby={`room-${card.slug}`}
              >
                <div className={styles.cardHead}>
                  <h2 id={`room-${card.slug}`} className={styles.roomName}>
                    {card.label}
                  </h2>
                  <Link href={`/chat?room=${card.slug}`} className={styles.openRoomLink}>
                    Open room →
                  </Link>
                </div>

                <div className={styles.scheduleList}>
                  {card.series.length > 0 ? (
                    card.series.map((s) => (
                      <p key={s.id} className={styles.scheduleItem}>
                        <span className={styles.scheduleTitle}>{s.title}:</span>{" "}
                        {formatSeriesSchedulePlain(s)} ({s.duration_minutes} min)
                      </p>
                    ))
                  ) : (
                    <p className={styles.scheduleItem}>Upcoming special webinar</p>
                  )}
                </div>

                {card.nextDates.length > 0 && (
                  <div className={styles.nextBlock}>
                    <p className={styles.nextHeading}>Next dates</p>
                    <ul className={styles.nextList}>
                      {card.nextDates.map((occ) => (
                        <li key={`${occ.kind}-${occ.id}-${occ.date}-${occ.start_time}`}>
                          {formatOccurrenceCentral(occ, now)}
                          {card.series.length !== 1 || occ.kind === "extra"
                            ? ` — ${occ.title}`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className={styles.actions}>
                  <a href={card.links.webcalUrl} className={styles.btnPrimary}>
                    Apple Calendar / Outlook
                  </a>
                  <a
                    href={card.links.googleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.btnSecondary}
                  >
                    Google Calendar
                  </a>
                  <a
                    href={card.links.httpsUrl}
                    download={`${card.slug}-webinars.ics`}
                    className={styles.btnSecondary}
                  >
                    Download file
                  </a>
                </div>

                <p className={styles.note}>
                  Subscribe once. If a webinar moves or is cancelled, your calendar updates by itself
                  (it can take up to a day).
                </p>
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
