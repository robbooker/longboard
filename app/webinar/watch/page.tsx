import type { Metadata } from "next";
import { cookies } from "next/headers";
import WebinarEnded from "@/components/webinar/WebinarEnded";
import WebinarOpenBeacon from "@/components/webinar/WebinarOpenBeacon";
import WebinarTags from "@/components/webinar/WebinarTags";
import WebinarWatch from "@/components/webinar/WebinarWatch";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
import { SECOND_PAYCHECK_WEBINAR, briefingLabel, hasBriefingClosed } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";
import {
  resolveWatchPageData,
  supabaseWebinarWatchStore,
  WATCH_COOKIE_NAME,
} from "@/lib/webinar/watch";
import type { WatchPageData } from "@/lib/webinar/watchShared";

export const dynamic = "force-dynamic";

const PAGE_TITLE = bookerTitle(`Your briefing | ${SECOND_PAYCHECK_WEBINAR.title}`);

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: `Watch ${SECOND_PAYCHECK_WEBINAR.title}.`,
  robots: {
    index: false,
    follow: false,
  },
  referrer: "no-referrer",
};

export default async function WebinarWatchPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(WATCH_COOKIE_NAME)?.value;
  const db = createChatAdminClient();

  // After the close time nobody's link plays the video: skip the lookup and show the ended state.
  const ended = hasBriefingClosed(new Date(), SECOND_PAYCHECK_WEBINAR);
  let data: WatchPageData = ended ? { access: false, ended: true } : { access: false };
  if (db && !ended) {
    data = await resolveWatchPageData(token, {
      config: SECOND_PAYCHECK_WEBINAR,
      media: SECOND_PAYCHECK_MEDIA,
      store: supabaseWebinarWatchStore(db),
    });
  }

  const fontClass = `${gainersHead.variable} ${gainersBody.variable}`;
  return (
    <>
      {!data.access && data.ended ? (
        <WebinarEnded config={SECOND_PAYCHECK_WEBINAR} fontClass={fontClass} />
      ) : (
        <WebinarWatch initialData={data} fontClass={fontClass} label={briefingLabel()} />
      )}
      {data.access && <WebinarOpenBeacon />}
      <WebinarTags
        googleTagId={SECOND_PAYCHECK_WEBINAR.googleTagId}
        metaPixelId={SECOND_PAYCHECK_WEBINAR.metaPixelId}
      />
    </>
  );
}
