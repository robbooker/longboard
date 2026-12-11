import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { validTimeZone } from "@/lib/chatMemberLocation";
import { findChatMemberLocation } from "@/lib/chatMembers";
import { formatShortZoneLabel } from "@/lib/webinarCalendar/ics";
import { buildMemberWebinarCalendar } from "@/lib/webinarCalendar/memberCalendar";
import WebinarCalendarView from "@/components/chat/webinarCalendar/WebinarCalendarView";
import ChatUsageBeacon from "@/components/chat/ChatUsageBeacon";
import styles from "./WebinarCalendar.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Webinar calendar"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function ChatWebinarCalendarPage() {
  const auth = await requireChatUser();
  if (!auth.ok) redirect("/chat/login");

  const db = createChatAdminClient();
  const isBrowserSession = !auth.apiToken && !auth.agent && !auth.access?.botRooms;
  const location =
    db && isBrowserSession ? await findChatMemberLocation(db, auth.user.id).catch(() => null) : null;
  const now = new Date();
  const timeZone = validTimeZone(location?.time_zone);
  const zoneLabel = timeZone ? formatShortZoneLabel(timeZone, now) : null;

  const calendar = await buildMemberWebinarCalendar(auth.access, now, timeZone);
  const roomCards = calendar.ok ? calendar.rooms : [];

  return (
    <main className={styles.page}>
      <ChatUsageBeacon feature="calendar-of-events" />
      <div className={styles.wrap}>
        <p className={styles.back}>
          <Link href="/chat">← Back to chat</Link>
        </p>

        <header className={styles.header}>
          <h1 className={styles.title}>Webinar calendar</h1>
          <p className={styles.lede}>
            Add your webinar rooms to Apple Calendar, Outlook or Google Calendar and get a reminder
            10 minutes before each session starts. Times below are shown in{" "}
            {zoneLabel ?? "US Central time"} — your calendar app will convert them to your local
            time automatically.
          </p>
        </header>

        {!calendar.ok ? (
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
          <>
            <WebinarCalendarView
              rooms={roomCards}
              occurrences={calendar.occurrences}
              todayCentral={calendar.todayCentral}
              nowMinutesCentral={calendar.nowMinutesCentral}
              timeZone={timeZone}
              zoneLabel={zoneLabel}
            />

            <section
              className={styles.subscribeSection}
              aria-labelledby="cal-subscribe-heading"
            >
              <h2 id="cal-subscribe-heading" className={styles.sectionHeading}>
                Add these to your own calendar
              </h2>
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
                        {card.displayName}
                      </h2>
                      <Link href={card.openRoomHref} className={styles.openRoomLink}>
                        Open {card.roomLabel} →
                      </Link>
                    </div>

                    <div className={styles.scheduleList}>
                      {card.series.length > 0 ? (
                        card.series.map((s) => (
                          <p key={s.id} className={styles.scheduleItem}>
                            {s.title.trim() !== card.displayName && (
                              <>
                                <span className={styles.scheduleTitle}>{s.title}:</span>{" "}
                              </>
                            )}
                            {s.schedulePlain} ({s.durationMinutes} min)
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
                            <li key={occ.key}>
                              {occ.formattedCentral}
                              {occ.showTitle ? ` — ${occ.title}` : ""}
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
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.btnSecondary}
                      >
                        Download file
                      </a>
                    </div>

                    <p className={styles.note}>
                      Subscribe once. If a webinar moves or is cancelled, your calendar updates by
                      itself (it can take up to a day).
                    </p>
                  </section>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
