import { CHAT_ROOMS, isAnnouncementRoom, roomHasSummaries, type ChatRoom } from "@/lib/publicChat";
import { accessHasEntitlement, INNER_CIRCLE_ENTITLEMENT } from "@/lib/memberAccess";

/** Independent verified memberships. A ShortScout identity never implies LB access. */
export type ChatEntitlements = {
  longboard: boolean;
  boardroom?: boolean; // Exact server-verified cohort 1 or 2 tag; absent fails closed.
  shortscout: boolean; // Exact verified mastermind entitlement for SS rooms.
  shortscoutMember?: boolean; // Other verified paid tiers retain SOCIAL.
  admin: boolean;
  /**
   * #330: a bot account (chat_bot_accounts). When present these are its only rooms, whatever else
   * is set, and it has no direct messages. Only the API-token sign-in ever sets it.
   */
  botRooms?: string[];
  /**
   * #384: active entitlement keys from purchases or admin grants (member_entitlements), e.g.
   * "gainers", "reader", "club-room". Present only when there is at least one. Check it with
   * accessHasEntitlement (lib/memberAccess.ts); never set it from anything a browser sent.
   */
  member?: string[];
};

/** #384: an active entitlement on this access (bots never have any). */
function entitled(access: ChatEntitlements, key: string) {
  return !access.botRooms && Array.isArray(access.member) && access.member.includes(key);
}

/** Chat members plus Booker Stock Club buyers (#384's 'gainers'): opens Gainers and Booker Stock Club. */
function gainersBaseAccess(access: ChatEntitlements) {
  return access.longboard || access.shortscout || !!access.shortscoutMember || entitled(access, "gainers");
}

/**
 * The Gainers room's rule: chat members, Booker Stock Club buyers (#384's 'gainers'), and
 * IC Short Sellers (#597's 'ic'). Opening 'gainers' also opens the Gainers Table and Gainer Balloons.
 */
function gainersAccess(access: ChatEntitlements) {
  return gainersBaseAccess(access) || entitled(access, "ic");
}

/**
 * #386: who can open the Booker Stock Club room: an active "club-room" entitlement (#384), or the
 * base Gainers rule (chat members and 'gainers' buyers — NOT IC-only, #597). The database has the
 * same rule (chat_account_has_room, 20261109120000_chat_stock_club.sql / 20261216120000_chat_ic_gets_gainers_reader.sql).
 */
export function clubRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  return accessHasEntitlement(access, "club-room") || gainersBaseAccess(access);
}

/**
 * #537: who can open the Webinars room: exactly the people who can open Booker Stock Club (every LB
 * and SS member, and club buyers), so a webinar for everyone has one room everyone can talk in.
 * Unlike the club, chat here is open: whoever can open it can post (canWriteChatRoom). The database
 * has the same rule (chat_account_has_room, 20261127130000_chat_webinars_room.sql).
 */
export function webinarsRoomAccess(access: ChatEntitlements): boolean {
  return clubRoomAccess(access);
}

/**
 * #541: who can open the two Rockwell rooms ("rockwell", the webinar room with open chat, and
 * "rockwell-announcements", its read-only announcements and recordings room). One rule for both:
 *  - an active "rockwell" entitlement (#384; an admin grants it to a named member on /admin/members), or
 *  - a member with the LB chat (`longboard` and `boardroom`: exactly the rule of the "main" room;
 *    an absent `boardroom` counts as no), or
 *  - a member with the SS chat (`shortscout`: the verified mastermind membership, exactly the rule
 *    of the "shortscout" room).
 * Not enough on their own: a Longboard profile outside the Boardroom (no LB room), another paid
 * ShortScout tier (`shortscoutMember`, which keeps Social but has no SS room) and a Booker Stock
 * Club purchase ("gainers" / "club-room"). Those members get in only through a "rockwell" grant.
 * Admins have every room (allowedChatRooms); a bot account never has these (none lists them).
 * The database has the same rule in one function, public.chat_account_has_rockwell
 * (20261129120000_chat_rockwell_rooms.sql), which every room function there calls.
 */
export function rockwellRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  const lbMember = access.longboard && !!access.boardroom;
  const ssMember = access.shortscout;
  // ROCKWELL RULE. "Either" chat. For "both", change || to && on the next line (and the
  // matching OR in chat_account_has_rockwell).
  const memberships = lbMember || ssMember;
  return accessHasEntitlement(access, "rockwell") || memberships;
}

/**
 * #550: who can open the three IC Short Sellers rooms ("ic-chat", "ic-announcements",
 * "short-selling-news"):
 *  - an active "ic" entitlement (the owner's Inner Circle list, granted on /admin/members), OR
 *  - the SS chat (access.shortscout, i.e. ShortScout mastermind).
 * "ic-webinar" uses icWebinarRoomAccess below (these members plus every Longboard member).
 * Admins are handled before this helper; bots follow only their explicit botRooms list.
 * Mirrors public.chat_account_has_ic (20261210120000_chat_ss_mastermind_by_hand.sql).
 */
export function icRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  return accessHasEntitlement(access, "ic") || !!access.shortscout;
}

export function solAlertsRoomAccess(access: ChatEntitlements): boolean {
  return !access.botRooms && ((access.longboard && access.admin) || icRoomAccess(access));
}

/**
 * Who can open the IC Short Sellers Webinar room ("ic-webinar"): everyone who has the IC Short
 * Sellers rooms (active "ic" entitlement or ShortScout mastermind) PLUS every Longboard member
 * (access.longboard, which includes all Longboard Boardroom members).
 * Admins are handled before this helper; bots follow only their explicit botRooms list.
 * Mirrors public.chat_account_has_room / chat_account_room_recipient_eligible / chat_account_rooms
 * (20261230120000_chat_ic_webinar_open.sql).
 */
export function icWebinarRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  return icRoomAccess(access) || access.longboard;
}

/**
 * Who can open the BSC Inner Circle room ("bsc-inner-circle": the members-only Q&A and masterclasses):
 * only an active "bsc-inner-circle" entitlement, the Inner Circle add-on of the Booker Stock Club.
 * Not the club alone, not Longboard or SS Mastermind, and not IC Short Sellers (another membership).
 * Admins are handled before this helper; bots follow only their explicit botRooms list.
 * Mirrors the 'bsc-inner-circle' rule in public.chat_account_has_room / chat_account_room_recipient_eligible /
 * chat_personal_ai_account_rooms (20270226120000_chat_inner_circle_room.sql).
 */
export function innerCircleRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  return accessHasEntitlement(access, INNER_CIRCLE_ENTITLEMENT);
}

/**
 * Who can open the private Mgmt chat room ("mgmt"): only an account holding an active "mgmt-team"
 * entitlement, given by hand to a named person. Nothing else opens it: not a membership, and NOT
 * the admin role (allowedChatRooms leaves it out of an admin's rooms unless they hold the grant).
 * A bot account opens it only when its allowed_rooms lists it (Booker Bot, which posts there).
 * Mirrors the 'mgmt' rule in public.chat_account_has_room / chat_account_room_recipient_eligible /
 * chat_account_rooms (20270124120000_chat_mgmt_room.sql).
 */
export function mgmtRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  return accessHasEntitlement(access, "mgmt-team");
}

/**
 * #549: who can open the Public Webinar room ("public-webinar"): every signed-in non-bot chat
 * account that holds a real membership (Longboard, any paid ShortScout tier) or any active
 * entitlement (Booker Stock Club, Rockwell, public-webinar, or future doors). An account with no
 * membership and no active entitlement (e.g. revoked or lapsed) gets false.
 * Mirrors public.chat_account_has_public_webinar (20261130120000_chat_public_webinar.sql).
 */
export function publicWebinarRoomAccess(access: ChatEntitlements): boolean {
  if (access.botRooms) return false;
  return (
    access.longboard ||
    access.shortscout ||
    !!access.shortscoutMember ||
    (Array.isArray(access.member) && access.member.length > 0)
  );
}

/**
 * #549: true only for a non-bot account with no real membership or entitlement beyond
 * 'public-webinar' (missing or empty access also counts as public-only, failing closed).
 * Bots, admins, Longboard members, ShortScout members, and any other entitlement (club,
 * Rockwell, etc.) are NOT public-only.
 */
export function isPublicOnlyAccount(access: ChatEntitlements): boolean {
  if (!access) return true;
  if (access.botRooms) return false;
  return !(
    access.admin ||
    access.longboard ||
    access.shortscout ||
    !!access.shortscoutMember ||
    (Array.isArray(access.member) && access.member.some((key) => key !== "public-webinar"))
  );
}

/**
 * #549: whether this signed-in account holds a real membership or an entitlement beyond the open
 * public-webinar door (Longboard, any ShortScout paid tier, Booker Stock Club, Rockwell, admins).
 * Bots never pass. Mirrors public.chat_account_has_non_public_membership.
 */
export function hasNonPublicMembership(access: ChatEntitlements): boolean {
  return !!access && !access.botRooms && !isPublicOnlyAccount(access);
}

export function allowedChatRooms(access: ChatEntitlements): ChatRoom[] {
  if (access.botRooms) {
    const rooms = access.botRooms;
    return CHAT_ROOMS.map((room) => room.slug).filter((room) => room !== "admins" && room !== "sol-alerts" && rooms.includes(room));
  }
  // #332: the admins room is reached only through this line; no other tier below ever lists it.
  // The private Mgmt chat room is the one room an admin does not get by being an admin (mgmtRoomAccess).
  if (access.longboard && access.admin)
    return CHAT_ROOMS.map((room) => room.slug).filter((room) => room !== "mgmt" || mgmtRoomAccess(access));
  const rooms: ChatRoom[] = [];
  if (access.longboard && access.boardroom) rooms.push("main");
  if (access.longboard || access.shortscout || access.shortscoutMember) rooms.push("social");
  if (access.shortscout) rooms.push("shortscout");
  if (access.longboard && access.boardroom) rooms.push("lb-announcements");
  if (access.shortscout) rooms.push("ss-announcements");
  // #384: Booker Stock Club members (the 'gainers' entitlement) have Gainers too, which also opens
  // the Gainers Table and the News Feed (both check this room).
  if (gainersBaseAccess(access)) rooms.push("gainers");
  if (access.longboard && access.boardroom) rooms.push("lb-recordings");
  if (access.shortscout) rooms.push("ss-recordings");
  // #302: every chat member is in What's New, with no joining step.
  if (access.longboard || access.shortscout || access.shortscoutMember) rooms.push("whats-new");
  // #322: Developers is open to every chat member too, like Social: anyone posts, no joining step.
  if (access.longboard || access.shortscout || access.shortscoutMember) rooms.push("developers");
  // #340: LB Review is open to every chat member too, for now.
  if (access.longboard || access.shortscout || access.shortscoutMember) rooms.push("lb-review");
  // #341: Runner Watch is open to every chat member too.
  if (access.longboard || access.shortscout || access.shortscoutMember) rooms.push("runner-watch");
  // #386: Booker Stock Club, read-only. Its rule lives in one place (clubRoomAccess).
  if (clubRoomAccess(access)) rooms.push("club");
  // #537: Webinars, for all-member webinars with open chat: exactly the people who have Booker
  // Stock Club (webinarsRoomAccess).
  if (webinarsRoomAccess(access)) rooms.push("webinars");
  // #537: and the recordings of those webinars (Recordings > Booker Stock Club), for the same people.
  // Admins post there, members read and react, as in LB Recordings and SS Recordings.
  if (webinarsRoomAccess(access)) rooms.push("club-recordings");
  // #482: AI Insights repeats the SS room's words, so it has exactly SS's members.
  if (access.shortscout) rooms.push("ai-insights");
  // #541: Rockwell's webinar room (open chat) and its announcements room (admins post). One rule for both.
  if (rockwellRoomAccess(access)) rooms.push("rockwell", "rockwell-announcements");
  // #550: IC Short Sellers rooms. IC-only accounts land on ic-chat first.
  // ic-webinar has its own wider rule (icWebinarRoomAccess): IC + ShortScout mastermind + every Longboard member.
  if (icRoomAccess(access)) rooms.push("ic-chat");
  if (icWebinarRoomAccess(access)) rooms.push("ic-webinar");
  if (icRoomAccess(access)) rooms.push("ic-announcements", "short-selling-news");
  // #597: IC-only accounts also get the Gainers room (after ic-chat so their default landing room stays ic-chat).
  if (!gainersBaseAccess(access) && gainersAccess(access)) rooms.push("gainers");
  // #567: The Options Guy Alerts reuses the Rockwell rule (all LB, SS, and Rockwell members).
  if (rockwellRoomAccess(access)) rooms.push("options-alerts");
  if (solAlertsRoomAccess(access)) rooms.push("sol-alerts");
  // Never anyone's default first room: whoever has it has the club's rooms above it.
  if (innerCircleRoomAccess(access)) rooms.push("bsc-inner-circle");
  // #549: Public Webinar: appended last so nobody's default first room changes.
  if (publicWebinarRoomAccess(access)) rooms.push("public-webinar");
  // The private Mgmt chat room: only the people it was given to. After everything else, so it is
  // never anyone's default first room.
  if (mgmtRoomAccess(access)) rooms.push("mgmt");
  return rooms;
}

export function canAccessChatRoom(access: ChatEntitlements, room: ChatRoom): boolean {
  return allowedChatRooms(access).includes(room);
}

/** #334/#549: rooms whose summaries this member may see in their inbox (none for public-webinar-only accounts). */
export function allowedSummaryRooms(access: ChatEntitlements): ChatRoom[] {
  return canUseChatAi(access) ? allowedChatRooms(access).filter(roomHasSummaries) : [];
}

/** #330/#549: bot accounts (as on main) and public-webinar-only guests can't send, receive or read direct messages. */
export function canUseDirectMessages(access: ChatEntitlements) {
  return !!access && !access.botRooms && !isPublicOnlyAccount(access);
}

/** #549: public-webinar-only guests may send text messages only, not upload or attach files (bots keep main's rules). */
export function canUploadChatAttachments(access: ChatEntitlements): boolean {
  return !isPublicOnlyAccount(access);
}

/** #549: public-webinar-only guests cannot trigger paid AI routes (/summary, semantic search, transcription, clarity). */
export function canUseChatAi(access: ChatEntitlements): boolean {
  return !isPublicOnlyAccount(access);
}

/** #549: public-webinar-only guests can read and vote in polls, not create them (bots keep main's rules). */
export function canCreateChatPolls(access: ChatEntitlements): boolean {
  return !isPublicOnlyAccount(access);
}

export type ChatSearchRoom = "main" | "social" | "shortscout" | "developers" | "lb-review" | "runner-watch" | "webinars" | "public-webinar" | "rockwell" | "ic-chat" | "ic-webinar" | "bsc-inner-circle" | "admins";

/** Search includes only the conversation rooms this member can read (Developers #322, Webinars #537, Rockwell #541, Public Webinar #549, IC Short Sellers #550). */
export function allowedChatSearchRooms(access: ChatEntitlements): ChatSearchRoom[] {
  return allowedChatRooms(access).filter(
    (room): room is ChatSearchRoom =>
      room === "main" || room === "social" || room === "shortscout" || room === "developers" || room === "lb-review" || room === "runner-watch" || room === "webinars" || room === "public-webinar" || room === "rockwell" || room === "ic-chat" || room === "ic-webinar" || room === "bsc-inner-circle" || room === "admins",
  );
}

/**
 * #457: how a request signed in, for the rooms where that matters. Pass the auth result itself
 * (requireChatUser's), so a personal API token or an agent token is never mistaken for a browser.
 */
export type ChatWriteSource = { apiToken?: boolean; agent?: unknown };

/**
 * Who may post in a room. #457: in Booker Stock Club only a chat admin signed in through the
 * browser posts (members read and react). An API token, even an admin's own, and an agent never
 * do, and leaving out the sign-in source counts as a token (fails closed). #562: while a webinar is
 * live in the club members chat there too; that is canChatInLiveClub plus the database's answer,
 * asked by the send and edit routes, not this function. #568: Public Webinar uses the same pattern
 * (admins always via browser; non-admins only while a webinar is live there, via
 * canChatInLivePublicWebinar plus public.chat_public_webinar_live).
 */
export function canWriteChatRoom(access: ChatEntitlements, room: ChatRoom, source?: ChatWriteSource) {
  if (room === "gainers" || room === "sol-alerts" || !canAccessChatRoom(access, room)) return false;
  if (room === "club") return access.admin && !access.botRooms && !!source && !source.apiToken && !source.agent;
  // #568: Public Webinar chat opens for non-admins only while a webinar is live; admins always post via browser.
  if (room === "public-webinar") return access.admin && !access.botRooms && !!source && !source.apiToken && !source.agent;
  // #567: The Options Guy Alerts is read-only for members; only the feed bot (ingest) and chat admins (browser sign-in) post.
  if (room === "options-alerts") return access.admin && !access.botRooms && !!source && !source.apiToken && !source.agent;
  // #550: Short Selling News is read-only for members; admins and bot accounts listing the room may post.
  if (room === "short-selling-news") return access.admin || !!access.botRooms?.includes("short-selling-news");
  return !isAnnouncementRoom(room) || access.admin;
}

/**
 * #562: who may chat in Booker Stock Club while a webinar is live there: anyone who can open the
 * room, signed in through the browser as themselves (never a bot account, an API token or an
 * agent; leaving out the sign-in source fails closed, as in canWriteChatRoom). Whether a webinar is
 * live is the database's answer (public.chat_club_live, read by lib/chatClubLive.ts); this is only
 * the "who". Words only: files, polls and typing stay with canWriteChatRoom (admins).
 */
export function canChatInLiveClub(access: ChatEntitlements, source?: ChatWriteSource) {
  return canAccessChatRoom(access, "club") && !access.botRooms && !!source && !source.apiToken && !source.agent;
}

/**
 * #568: who may chat in Public Webinar while a webinar is live there: anyone who can open the room
 * (members and open-door guests), signed in through the browser as themselves (never a bot account,
 * an API token or an agent; leaving out the sign-in source fails closed). Whether a webinar is live
 * is the database's answer (public.chat_public_webinar_live, read by lib/chatPublicWebinarLive.ts).
 */
export function canChatInLivePublicWebinar(access: ChatEntitlements, source?: ChatWriteSource) {
  return canAccessChatRoom(access, "public-webinar") && !access.botRooms && !!source && !source.apiToken && !source.agent;
}

/**
 * #482: who may start a new post (not a reply). In AI Insights members only reply, through the Reply
 * button; new posts are the AI's and a chat admin's own, signed in through the browser (as in Booker
 * Stock Club). Everywhere else it is canWriteChatRoom. The database has the same rule
 * (enforce_chat_ai_insights_post, 20261121130000_chat_ai_insights.sql).
 */
export function canStartChatPost(access: ChatEntitlements, room: ChatRoom, source?: ChatWriteSource) {
  if (!canWriteChatRoom(access, room, source)) return false;
  if (room === "ai-insights") return access.admin && !access.botRooms && !!source && !source.apiToken && !source.agent;
  return true;
}
