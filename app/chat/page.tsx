import { Fragment } from "react";
import { canReadSecurityChecks } from "@/lib/securityChecks";
import PublicChat from "@/components/chat/PublicChat";
import { CHAT_COLUMN_WIDTHS_SCRIPT } from "@/lib/chatColumnWidths";
import { allowedChatRooms, canCreateChatPolls, canUploadChatAttachments, canUseChatAi, canUseDirectMessages, hasNonPublicMembership } from "@/lib/chatAccess";
import { canLinkShortScout, hasShortScoutSignIn, requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { chatAccessNotice } from "@/lib/chatAccessNotice";
import { helperAllowedFor, helperAudience } from "@/lib/chatHelperAudience";
import { stageModeAllowed } from "@/lib/chatStageMode";
import { stageVideoConfig } from "@/lib/chatStageVideo";
import { loadChatBootstrap } from "@/lib/chatBootstrap";
import { loadSidebarPagesWithin } from "@/lib/chatPagesServer";
import { loadSidebarPinsWithin } from "@/lib/chatPinsServer";
import { chatAppsFor } from "@/lib/chatApps.server";
import { canSeeUpgradeRow } from "@/lib/members/upgradeOffer";
import { canUseGoalGrid } from "@/lib/goalGrid/access";
import { canOpenYourAiPage } from "@/lib/bringAi/access";
import { chatLoginPageQuery, GAMES_LOGIN_PAGE, GAMES_PATH } from "@/lib/chatLoginPage";
export const dynamic = "force-dynamic";
import { CHAT_ROOMS, parseChatRoom } from "@/lib/publicChat";
import type { Metadata } from "next";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { CHAT_EARLY_DRAFT_SCRIPT } from "@/lib/chatEarlyDraft";
import { CHAT_DUAL_VIEW_SCRIPT } from "@/lib/chatDualView";
import { chatRealtimeExpectation } from "@/lib/chatRealtimeGrant";
import { chatRealtimeEarlyScript } from "@/lib/chatRealtimeToken";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { shortScoutProfileState } from "@/lib/chatShortScoutProfile";
import { bookerTitle } from "@/lib/bookerTitle";
import { hasDeveloperAccess } from "@/lib/chatDeveloperAccess";
import { loadGoLiveScheduleData } from "@/lib/chatWebinarScheduleServer";
import { readStudioLive, studioHostAllowed, studioMembersEnabled, studioWatchAllowed } from "@/lib/studioServer";

export const metadata: Metadata = {
  title: bookerTitle(),
  description: "Member chat rooms for Rob Booker Chat.",
};

export default async function ChatPage({
  searchParams,
}: {
  searchParams: Promise<{
    popout?: string | string[];
    room?: string | string[];
    dm?: string | string[];
    thread?: string | string[];
    page?: string | string[];
    stage?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const room = parseChatRoom(params.room) ?? "main";
  const auth = await requireChatUser();
  if (!auth.ok) {
    // A known page (/chat?page=free-willy) rides through the sign-in; anything else is dropped.
    if (auth.status === 401)
      redirect(
        `/chat/login?room=${room}${params.popout === "1" ? "&popout=1" : ""}${params.stage === "1" ? "&stage=1" : ""}${chatLoginPageQuery(params.page)}`,
      );
    // "We could not check" (503) is our trouble, never the member's account: lib/chatAccessNotice.ts.
    const notice = chatAccessNotice(auth.status);
    return (
      <main style={{ padding: 32 }} data-chat-access-notice={notice.trouble ? "trouble" : "no-access"}>
        <h1>{notice.title}</h1>
        <p>{notice.body}</p>
      </main>
    );
  }
  // Games is a page of its own; its name only rides through the sign-in (lib/chatLoginPage.ts).
  if (params.page === GAMES_LOGIN_PAGE) redirect(GAMES_PATH);
  const rooms = allowedChatRooms(auth.access);
  // #441: a page's link (/chat?page=<name>) keeps its page when the member's first room is another one.
  const page =
    typeof params.page === "string" && params.page ? `&page=${encodeURIComponent(params.page)}` : "";
  // #543: drop stage when redirecting to a fallback room (their first allowed room may not have a stage).
  if (!rooms.includes(room))
    redirect(`/chat?room=${rooms[0] ?? "social"}${params.popout === "1" ? "&popout=1" : ""}${page}`);
  // #620: when the Studio member switch is on and Studio is live, ?stage=1 lands on the Studio watch page.
  if (
    params.stage === "1" &&
    studioMembersEnabled(room) &&
    studioWatchAllowed(auth, room) &&
    (await readStudioLive(room)).live
  ) {
    redirect(`/chat/studio/watch?room=${room}`);
  }
  const admin = isChatAdmin(auth);
  const isPopout = params.popout === "1";
  // #454: the Developers link in the sidebar, read alongside the first page (no extra browser request).
  const developerAccess = hasDeveloperAccess(createChatAdminClient(), auth);
  // The "Upgrade to Inner Circle" row in Apps: yes or no. Started here so its one lookup runs beside
  // the other reads; anything going wrong hides the row and never breaks the page.
  const innerCircleUpgrade = Promise.resolve().then(() => canSeeUpgradeRow(auth, createChatAdminClient)).catch(() => false);
  // Admin-only real webinar schedule for the sidebar "Go live" list; never read or sent for members.
  const goLiveSchedule = admin && !isPopout ? loadGoLiveScheduleData() : Promise.resolve(null);
  // #444: one profile once the linked ShortScout profile was merged into this one. Its one lookup
  // reads nothing the bootstrap writes, so it starts here and runs beside the bootstrap; it is
  // still awaited only after the bootstrap has loaded, so a failed bootstrap answers as before.
  const shortScoutProfileRead = shortScoutProfileState(createChatAdminClient(), auth);
  shortScoutProfileRead.catch(() => undefined);
  // The sidebar's page list (Calendar of Events, the Pages group), for the same members the browser
  // asks for it (those with Social). Read beside the bootstrap so the rows are in the first paint and
  // nothing below them moves a moment later. It never rejects; null leaves it to the browser's read,
  // and so does a read that has not answered in 1.5 s: a slow page list never holds the chat page.
  // A pop-out (?popout=1) still draws the room list, so it reads too; the pane views (Dual, Quad,
  // Six, the Studio, the pop-out windows on their own routes) never draw these rows and never read.
  const sidebarPages = rooms.includes("social") ? loadSidebarPagesWithin(auth) : Promise.resolve(null);
  // The Pinned section, for the same reason and with the same limit.
  const sidebarPins = loadSidebarPinsWithin(auth);
  let bootstrap;
  try {
    const early =
      !!params.room && !!parseChatRoom(params.room) && !isPopout &&
      !params.dm && !params.thread && !params.page && !params.stage;
    bootstrap = await loadChatBootstrap(auth, room, early);
  } catch {
    return (
      <main style={{ padding: 32 }}>
        <h1>Chat temporarily unavailable</h1>
        <p>Your chat could not load. Please refresh to try again.</p>
      </main>
    );
  }
  const shortScoutProfile = await shortScoutProfileRead;
  // #652: the realtime token request starts while the page loads (or a stored token whose rights
  // still match these is used). Nothing is fetched here: the browser asks the token route itself.
  const realtimeExpect = chatRealtimeExpectation(auth, bootstrap.member?.id);
  return (
    <>
      {/* #492: with Dual view on and room for two chats, a plain /chat opens Dual view. */}
      {Object.keys(params).length === 0 && <script dangerouslySetInnerHTML={{ __html: CHAT_DUAL_VIEW_SCRIPT }} />}
      {realtimeExpect && <script dangerouslySetInnerHTML={{ __html: chatRealtimeEarlyScript(realtimeExpect) }} />}
      <script dangerouslySetInnerHTML={{ __html: CHAT_EARLY_DRAFT_SCRIPT }} />
      <script dangerouslySetInnerHTML={{ __html: CHAT_COLUMN_WIDTHS_SCRIPT }} />
      {/* #666: the chat sits alone inside this keyed Fragment, not straight in the list beside the
          scripts above. When the chat's code arrives while React is part-way through taking over the
          server's HTML, React 19.2 starts the chat again and, for an item of a list, forgets its place
          in that list (resetWorkInProgress clears the fiber's Forked flag). Every useId inside then
          differs from the server's ("A tree hydrated but some attributes ... didn't match", the ids in
          Start New DM). The Fragment holds the place in the list, and it never has to start again.
          A Fragment draws nothing, so the page's HTML is the same. */}
      <Fragment key="chat">
      <PublicChat
        initialTheme={chatLookFromCookies(await cookies())}
        appVersion={process.env.VERCEL_GIT_COMMIT_SHA || process.env.CHAT_APP_VERSION || "development"}
        bootstrap={bootstrap}
        initialPages={(await sidebarPages) ?? undefined}
        initialPins={(await sidebarPins) ?? undefined}
        accountId={auth.user.id}
        roomRealtime={
          !auth.serverSession &&
          (room === "gainers" ||
            room === "social" ||
            room === "developers" ||
            room === "lb-review" ||
            room === "runner-watch" ||
            room === "club" ||
            room === "webinars" ||
            room === "public-webinar" ||
            room === "ic-webinar" ||
            room === "admins" ||
            (room === "main" && !!auth.access.boardroom))
        }
        realtimeRooms={
          auth.serverSession
            ? []
            : rooms.filter(
                (r) =>
                  r === "gainers" ||
                  r === "social" ||
                  r === "developers" ||
                  r === "lb-review" ||
                  r === "runner-watch" ||
                  r === "club" ||
                  r === "webinars" ||
                  r === "public-webinar" ||
                  r === "ic-webinar" ||
                  r === "admins" ||
                  (r === "main" && auth.access.boardroom),
              )
        }
        tourMember={!auth.apiToken && !auth.agent && hasNonPublicMembership(auth.access)}
        canUseDms={canUseDirectMessages(auth.access)}
        canAttach={canUploadChatAttachments(auth.access)}
        canUseAi={canUseChatAi(auth.access)}
        canCreatePolls={canCreateChatPolls(auth.access)}
        hasSeparateShortScoutProfile={shortScoutProfile === "separate"}
        shortScoutProfilesMerged={shortScoutProfile === "merged"}
        featureChannel={bootstrap.featureChannel}
        allowedRooms={rooms}
        serverSession={auth.serverSession}
        canLinkShortScout={canLinkShortScout(auth)}
        hasShortScoutSignIn={hasShortScoutSignIn(auth)}
        isAdmin={admin}
        securityChecksAllowed={canReadSecurityChecks(admin)}
        helperOn={helperAllowedFor(helperAudience(), {
          isAdmin: admin,
          canUseAi: canUseChatAi(auth.access),
          apiToken: auth.apiToken,
          agent: auth.agent,
          botRooms: auth.access.botRooms,
        })}
        // #501: opening stage mode at any time (the preview) and starting live video are for admins.
        stageMode={stageModeAllowed(admin)}
        // #502: live video is set up (LiveKit). Only then does a page ask whether its room is live;
        // without it nothing is asked and a member's page is as it was. No key or address is passed.
        stageVideo={!!stageVideoConfig()}
        studioHost={studioHostAllowed(auth)}
        // The Go live list opens the Studio only for rooms whose members can watch it there.
        studioMemberRooms={
          studioHostAllowed(auth)
            ? CHAT_ROOMS.filter((known) => studioMembersEnabled(known.slug)).map((known) => known.slug)
            : undefined
        }
        goLiveSchedule={(await goLiveSchedule) ?? undefined}
        apps={await chatAppsFor(auth)}
        innerCircleUpgrade={await innerCircleUpgrade}
        // The "Goal Grid" row in Apps, the quick switcher and the Helper: the page's own rule, yes or no.
        goalGrid={canUseGoalGrid(auth)}
        showYourAi={canOpenYourAiPage(auth)}
        developerAccess={await developerAccess}
        key={auth.user.id}
        room={room}
        popout={isPopout}
        phoneList={
          params.room === undefined &&
          params.dm === undefined &&
          params.thread === undefined &&
          params.page === undefined
        }
        fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
      />
      </Fragment>
    </>
  );
}
