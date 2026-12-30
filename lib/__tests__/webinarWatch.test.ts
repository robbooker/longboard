import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  SECOND_PAYCHECK_WEBINAR,
  WEBINAR_RISK_DISCLOSURE,
  safeHttpsUrl,
  type WebinarConfig,
} from "@/lib/webinar/secondPaycheck";
import {
  SECOND_PAYCHECK_MEDIA,
  type WebinarMediaConfig,
} from "@/lib/webinar/secondPaycheckMedia";
import {
  buildWatchMediaPayload,
  computeCaptionBottomPx,
  computeViewerKey,
  createProgressRateLimiter,
  decideSeekHandling,
  decideTapToContinueAction,
  decideVideoSourceLoad,
  decideWatchdogTripAction,
  defaultProgressRateLimiter,
  defaultWatchIpRateLimiter,
  effectiveOfferTopPx,
  evaluateAutoResume,
  formatTimeRemaining,
  getWatchStateReply,
  isFatalPlayError,
  nextExpectedPositionOnTimeUpdate,
  nextMenuIndex,
  offerAtSecondsForView,
  oppositeWatchView,
  pickDefaultCaptionLang,
  pickDefaultView,
  positionForViewSwitch,
  postWatchOfferClickReply,
  postWatchProgressReply,
  resolveWatchPageData,
  shouldIgnorePlayRejection,
  shouldReapplyResumeSeek,
  shouldSendClientFinalProgress,
  shouldShowTapToContinue,
  shouldSnapBack,
  shouldTriggerPlaybackWatchdog,
  shouldWriteLocalPosition,
  supabaseWebinarWatchStore,
  WATCH_COOKIE_NAME,
} from "@/lib/webinar/watch";

type WatchRow = {
  id: string;
  webinar_slug: string;
  first_name: string;
  email: string;
  flagged: boolean;
  watch_token: string;
  first_watched_at: string | null;
  last_watched_at: string | null;
  max_position_seconds: number;
  offer_clicked_at: string | null;
  updated_at: string;
};

type Filter =
  | { kind: "eq"; col: keyof WatchRow; val: unknown }
  | { kind: "is"; col: keyof WatchRow; val: null }
  | { kind: "lt"; col: keyof WatchRow; val: number };

function createFakeWatchSupabase(initialRows: WatchRow[] = []) {
  const rows: WatchRow[] = initialRows.map((r) => ({ ...r }));
  let failNextUpdate = false;

  const matches = (row: WatchRow, filters: Filter[]) =>
    filters.every((f) => {
      if (f.kind === "eq") return row[f.col] === f.val;
      if (f.kind === "is") return row[f.col] === null;
      const cur = row[f.col];
      return typeof cur === "number" && cur < f.val;
    });

  const pick = (row: WatchRow, cols: string) => {
    const out: Record<string, unknown> = {};
    for (const col of cols.split(",").map((c) => c.trim())) {
      out[col] = row[col as keyof WatchRow];
    }
    return out;
  };

  const client = {
    from(table: string) {
      if (table !== "webinar_registrations") throw new Error(`Unexpected table: ${table}`);
      const makeBuilder = (op: "select" | "update", payload?: Record<string, unknown>, selectCols = "*") => {
        const filters: Filter[] = [];
        let returningCols: string | null = op === "select" ? selectCols : null;

        const execute = () => {
          if (op === "select") {
            const found = rows.filter((r) => matches(r, filters));
            return { data: found.map((r) => pick(r, selectCols)), error: null };
          }
          if (failNextUpdate) {
            failNextUpdate = false;
            return { data: null, error: { message: "simulated db error" } };
          }
          const updated: WatchRow[] = [];
          for (const row of rows) {
            if (!matches(row, filters)) continue;
            Object.assign(row, payload!);
            updated.push(row);
          }
          return {
            data: returningCols ? updated.map((r) => pick(r, returningCols!)) : null,
            error: null,
          };
        };

        const builder = {
          eq(col: keyof WatchRow, val: unknown) {
            filters.push({ kind: "eq", col, val });
            return builder;
          },
          is(col: keyof WatchRow, val: null) {
            filters.push({ kind: "is", col, val });
            return builder;
          },
          lt(col: keyof WatchRow, val: number) {
            filters.push({ kind: "lt", col, val });
            return builder;
          },
          select(cols: string) {
            returningCols = cols;
            return builder;
          },
          async maybeSingle() {
            const res = execute();
            const list = Array.isArray(res.data) ? res.data : [];
            return { data: list[0] ?? null, error: res.error };
          },
          then<T1 = unknown, T2 = never>(
            onfulfilled?: ((v: ReturnType<typeof execute>) => T1 | PromiseLike<T1>) | null,
            onrejected?: ((r: unknown) => T2 | PromiseLike<T2>) | null,
          ) {
            return Promise.resolve(execute()).then(onfulfilled, onrejected);
          },
        };
        return builder;
      };

      return {
        select(cols: string) {
          return makeBuilder("select", undefined, cols);
        },
        update(patch: Record<string, unknown>) {
          return makeBuilder("update", patch);
        },
      };
    },
  };

  return {
    db: client as unknown as SupabaseClient,
    rows,
    failNextUpdateOnce() {
      failNextUpdate = true;
    },
  };
}

const VALID_TOKEN = "0123456789abcdef".repeat(4);
const FLAGGED_TOKEN = "fedcba9876543210".repeat(4);
const UNKNOWN_TOKEN = "a".repeat(64);

const PUBLIC_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

const MEDIA_CONFIG: WebinarMediaConfig = {
  introVideoUrl: "https://cdn.example.test/intro.mp4",
  introVideoVerticalUrl: "https://cdn.example.test/intro-vertical.mp4",
  mainVideoUrl: "https://cdn.example.test/main.mp4",
  mainVideoVerticalUrl: "https://cdn.example.test/main-vertical.mp4",
  offerAtSeconds: 1800,
  offerAtSecondsVertical: 1650,
  offerUrl: "https://club.example.test/offer",
  offerLabel: "Join the Booker Stock Club for $1",
  captions: [
    {
      lang: "en",
      label: "English",
      introUrl: "https://cdn.example.test/captions/intro-en.vtt",
      mainUrl: "https://cdn.example.test/captions/main-en.vtt",
      mainVerticalUrl: "https://cdn.example.test/captions/vertical-en.vtt",
    },
    {
      lang: "de",
      label: "Deutsch",
      introUrl: null,
      mainUrl: "https://cdn.example.test/captions/main-de.vtt",
      mainVerticalUrl: "https://cdn.example.test/captions/vertical-de.vtt",
    },
    {
      lang: "es",
      label: "Español",
      introUrl: null,
      mainUrl: "https://cdn.example.test/captions/main-es.vtt",
      mainVerticalUrl: "https://cdn.example.test/captions/vertical-es.vtt",
    },
  ],
};

const hoisted = vi.hoisted(() => ({
  originAllowed: true,
  adminClient: null as SupabaseClient | null,
  cookieToken: undefined as string | undefined,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => hoisted.adminClient,
  requestOriginAllowed: () => hoisted.originAllowed,
}));

vi.mock("@/lib/fonts/gainersFonts", () => ({
  gainersHead: { variable: "font-head" },
  gainersBody: { variable: "font-body" },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === WATCH_COOKIE_NAME && hoisted.cookieToken ? { value: hoisted.cookieToken } : undefined,
  }),
}));

import { GET as tokenRedirectGet } from "@/app/webinar/w/[token]/route";
import { GET as watchStateGet } from "@/app/api/webinar/watch/state/route";
import { POST as watchProgressPost } from "@/app/api/webinar/watch/progress/route";
import { POST as watchOfferClickPost } from "@/app/api/webinar/watch/offer-click/route";
import WebinarWatchPage, { metadata as watchMetadata } from "@/app/webinar/watch/page";
import WebinarWatch from "@/components/webinar/WebinarWatch";

let fake: ReturnType<typeof createFakeWatchSupabase>;
const originalPublicSnapshot = { ...SECOND_PAYCHECK_WEBINAR };
const originalMediaSnapshot = { ...SECOND_PAYCHECK_MEDIA };

beforeEach(() => {
  // The routes read the real clock, and the briefing closes on Jan 3, 2027 (closesAtIso): from then
  // on they answer "closed". These tests are about the open briefing, so the date is pinned inside it
  // (only Date is faked; timers still run). The close itself is covered in webinarBriefingClose.test.ts.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T15:00:00Z") });
  fake = createFakeWatchSupabase([
    {
      id: "row-1",
      webinar_slug: "second-paycheck",
      first_name: "Alice",
      email: "alice@example.test",
      flagged: false,
      watch_token: VALID_TOKEN,
      first_watched_at: null,
      last_watched_at: null,
      max_position_seconds: 0,
      offer_clicked_at: null,
      updated_at: "2026-12-12T15:00:00.000Z",
    },
    {
      id: "row-flagged",
      webinar_slug: "second-paycheck",
      first_name: "Bot",
      email: "bot@example.test",
      flagged: true,
      watch_token: FLAGGED_TOKEN,
      first_watched_at: null,
      last_watched_at: null,
      max_position_seconds: 0,
      offer_clicked_at: null,
      updated_at: "2026-12-12T15:00:00.000Z",
    },
  ]);
  hoisted.adminClient = fake.db;
  hoisted.originAllowed = true;
  hoisted.cookieToken = undefined;
  defaultProgressRateLimiter.reset();
  defaultWatchIpRateLimiter.reset();
});

afterEach(() => {
  Object.assign(SECOND_PAYCHECK_WEBINAR, originalPublicSnapshot);
  Object.assign(SECOND_PAYCHECK_MEDIA, originalMediaSnapshot);
  vi.useRealTimers();
});

describe("safeHttpsUrl & media payload", () => {
  it("treats non-https or invalid video and offer URLs as null", () => {
    expect(safeHttpsUrl("https://cdn.example.test/video.mp4")).toBe("https://cdn.example.test/video.mp4");
    for (const bad of [
      null,
      undefined,
      "",
      "   ",
      "http://cdn.example.test/video.mp4",
      "javascript:alert(1)",
      "data:text/html,<script>",
      "ftp://files.example.test/v.mp4",
      "/relative/video.mp4",
      "not a url",
    ]) {
      expect(safeHttpsUrl(bad)).toBeNull();
    }

    const payload = buildWatchMediaPayload(
      {
        ...MEDIA_CONFIG,
        introVideoUrl: "http://insecure.example.test/intro.mp4",
        mainVideoUrl: "javascript:alert(1)",
        mainVideoVerticalUrl: "http://insecure.example.test/vertical.mp4",
        offerAtSecondsVertical: -5,
        offerUrl: "http://insecure.example.test/offer",
        captions: [
          {
            lang: "en",
            label: "English",
            introUrl: "http://insecure.example.test/intro-en.vtt",
            mainUrl: "https://cdn.example.test/captions/main-en.vtt",
            mainVerticalUrl: "javascript:alert(1)",
          },
          {
            lang: "de",
            label: "Deutsch",
            introUrl: "http://insecure.example.test/intro-de.vtt",
            mainUrl: null,
            mainVerticalUrl: "/relative/de.vtt",
          },
        ],
      },
      { maxPositionSeconds: 45 },
    );
    expect(payload.introVideoUrl).toBeNull();
    expect(payload.mainVideoUrl).toBeNull();
    expect(payload.mainVideoVerticalUrl).toBeNull();
    expect(payload.offerAtSecondsVertical).toBeNull();
    expect(payload.offerUrl).toBeNull();
    expect(payload.captions).toEqual([
      {
        lang: "en",
        label: "English",
        introUrl: null,
        mainUrl: "https://cdn.example.test/captions/main-en.vtt",
        mainVerticalUrl: null,
      },
    ]);
    expect(payload.resumeSeconds).toBe(45);
  });
});

describe("default caption language helper (pickDefaultCaptionLang)", () => {
  it("selects de/es from browser language, defaults en to off, respects stored choice, and handles unavailable languages", () => {
    expect(
      pickDefaultCaptionLang({ browserLanguage: "de-AT", availableLangs: ["en", "de", "es"] }),
    ).toBe("de");
    expect(
      pickDefaultCaptionLang({ browserLanguage: "es-MX", availableLangs: ["en", "de", "es"] }),
    ).toBe("es");
    expect(
      pickDefaultCaptionLang({ browserLanguage: "en-US", availableLangs: ["en", "de", "es"] }),
    ).toBe("off");
    expect(
      pickDefaultCaptionLang({
        storedChoice: "en",
        browserLanguage: "de-AT",
        availableLangs: ["en", "de", "es"],
      }),
    ).toBe("en");
    expect(
      pickDefaultCaptionLang({
        storedChoice: "off",
        browserLanguage: "es-MX",
        availableLangs: ["en", "de", "es"],
      }),
    ).toBe("off");
    expect(
      pickDefaultCaptionLang({ browserLanguage: "de-DE", availableLangs: ["en", "es"] }),
    ).toBe("off");
    expect(
      pickDefaultCaptionLang({ browserLanguage: "fr-FR", availableLangs: ["en", "de", "es"] }),
    ).toBe("off");
    expect(
      pickDefaultCaptionLang({
        storedChoice: "de",
        browserLanguage: "de-AT",
        availableLangs: ["en"],
      }),
    ).toBe("off");
  });
});

describe("view selection & offer timing helpers", () => {
  it("picks phone view only for upright narrow viewports when a vertical recording exists", () => {
    expect(
      pickDefaultView({ width: 390, height: 844, coarsePointer: true, hasVertical: true }),
    ).toBe("phone");
    expect(
      pickDefaultView({ width: 599, height: 900, coarsePointer: true, hasVertical: true }),
    ).toBe("phone");
    // iPad upright (768x1024) gets full view.
    expect(
      pickDefaultView({ width: 768, height: 1024, coarsePointer: true, hasVertical: true }),
    ).toBe("full");
    // 600px shorter side boundary gets full view.
    expect(
      pickDefaultView({ width: 600, height: 900, coarsePointer: true, hasVertical: true }),
    ).toBe("full");
    // Phone rotated on its side gets full view.
    expect(
      pickDefaultView({ width: 844, height: 390, coarsePointer: true, hasVertical: true }),
    ).toBe("full");
    // No vertical recording always gets full view.
    expect(
      pickDefaultView({ width: 390, height: 844, coarsePointer: true, hasVertical: false }),
    ).toBe("full");
  });

  it("selects the offer unlock timestamp for the current view with fallback to offerAtSeconds", () => {
    expect(offerAtSecondsForView("phone", 1800, 1650)).toBe(1650);
    expect(offerAtSecondsForView("phone", 1800, null)).toBe(1800);
    expect(offerAtSecondsForView("phone", 1800, 0)).toBe(0);
    expect(offerAtSecondsForView("full", 1800, 1650)).toBe(1800);
    expect(offerAtSecondsForView("full", null, 1650)).toBeNull();
    expect(offerAtSecondsForView("phone", null, null)).toBeNull();
  });
});

describe("seek snap-back helper (shouldSnapBack) & time remaining", () => {
  it("allows small drift within 1.5s and snaps both forward and backward jumps", () => {
    expect(shouldSnapBack(120, 120)).toBe(false);
    expect(shouldSnapBack(121.5, 120)).toBe(false);
    expect(shouldSnapBack(118.5, 120)).toBe(false);
    expect(shouldSnapBack(121.6, 120)).toBe(true);
    expect(shouldSnapBack(600, 120)).toBe(true);
    expect(shouldSnapBack(118.4, 120)).toBe(true);
    expect(shouldSnapBack(0, 120)).toBe(true);
    expect(shouldSnapBack(2, 0)).toBe(true);
    expect(shouldSnapBack(1, 0)).toBe(false);
    expect(shouldSnapBack(Number.NaN, 120)).toBe(false);
  });

  it("formats remaining time as mm:ss left", () => {
    expect(formatTimeRemaining(0)).toBe("00:00 left");
    expect(formatTimeRemaining(65)).toBe("01:05 left");
    expect(formatTimeRemaining(5400)).toBe("90:00 left");
  });
});

describe("no player controls, single-loader, & top-right toolbar source guards", () => {
  it("ensures WebinarWatch.tsx has no controls or src prop on video, sets airplay deny, removes switchingViewRef, and uses action sound label without aria-pressed", () => {
    const source = readFileSync(
      path.resolve(process.cwd(), "components/webinar/WebinarWatch.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/<video[^>]*\scontrols[\s>=]/);
    expect(source).not.toMatch(/<video[\s\S]*?\bsrc=/);
    expect(source).toContain("disablePictureInPicture");
    expect(source).toContain("disableRemotePlayback");
    expect(source).toContain('controlsList="nodownload noplaybackrate nofullscreen noremoteplayback"');
    expect(source).toContain('"x-webkit-airplay": "deny"');
    expect(source).not.toContain("switchingViewRef");
    expect(source).not.toContain("autoplayStartingRef");
    expect(source).toContain('"Turn sound on"');
    expect(source).toContain('"Turn sound off"');
    expect(source).not.toMatch(/aria-label=\{soundLabel\}[\s\S]{0,120}aria-pressed/);
    expect(source).toContain("pendingSeekRef.current !== null");
    expect(source).toContain("inert={needsTapToPlay || videoError}");
    expect(source).toContain("aria-hidden={needsTapToPlay || videoError || undefined}");
    expect(source).toMatch(/ref=\{stageFrameRef\}[\s\S]{0,120}tabIndex=\{-1\}[\s\S]{0,120}aria-label=/);
    // Every programmatic focus() call in WebinarWatch.tsx must pass { preventScroll: true }.
    const focusCalls = source.match(/\.focus\([^)]*\)/g) ?? [];
    expect(focusCalls.length).toBeGreaterThan(0);
    for (const call of focusCalls) {
      expect(call).toBe(".focus({ preventScroll: true })");
    }
  });

  it("renders the top-right toolbar inside the player frame element in Captions -> View -> Sound order with menu pattern and removes the old under-player control row", () => {
    const source = readFileSync(
      path.resolve(process.cwd(), "components/webinar/WebinarWatch.tsx"),
      "utf8",
    );
    const css = readFileSync(
      path.resolve(process.cwd(), "components/webinar/WebinarWatch.module.css"),
      "utf8",
    );

    const frameStart = source.indexOf("ref={stageFrameRef}");
    const toolbarStart = source.indexOf('role="toolbar"');
    const tapOverlayStart = source.indexOf("styles.tapOverlay");
    const underPlayerStart = source.indexOf("styles.underPlayerPhone");

    expect(frameStart).toBeGreaterThan(-1);
    expect(toolbarStart).toBeGreaterThan(frameStart);
    expect(tapOverlayStart).toBeGreaterThan(toolbarStart);
    expect(underPlayerStart).toBeGreaterThan(tapOverlayStart);

    // Slice the toolbar markup inside stageFrameRef and verify order & ARIA semantics.
    const toolbarSlice = source.slice(toolbarStart, tapOverlayStart);
    const captionsIdx = toolbarSlice.indexOf('aria-haspopup="menu"');
    const viewIdx = toolbarSlice.indexOf("aria-label={viewAriaLabel}");
    const soundIdx = toolbarSlice.indexOf("aria-label={soundLabel}");
    expect(captionsIdx).toBeGreaterThan(-1);
    expect(viewIdx).toBeGreaterThan(captionsIdx);
    expect(soundIdx).toBeGreaterThan(viewIdx);

    expect(toolbarSlice).toContain("aria-expanded={captionMenuOpen}");
    expect(toolbarSlice).toContain('role="menu"');
    expect(toolbarSlice).toContain('role="menuitemradio"');
    expect(toolbarSlice).toContain(">CC<");
    expect(toolbarSlice).toContain(">View<");
    expect(toolbarSlice).toContain(">Sound<");

    // Old under-player controls row is gone; thin progress bar and timeLeft remain under the frame.
    expect(source).not.toContain("phoneControlsRow");
    expect(source).not.toContain("renderSoundButton");
    const underPlayerSlice = source.slice(underPlayerStart);
    expect(underPlayerSlice).toContain("styles.progressTrack");
    expect(underPlayerSlice).toContain("timeLeftText");
    expect(underPlayerSlice).not.toContain("handleToggleMute");
    expect(underPlayerSlice).not.toContain("handleSwitchView");
    expect(underPlayerSlice).not.toContain("handleCaptionChange");

    // Skip intro stays available over Tap to continue during intro.
    const tapSlice = source.slice(tapOverlayStart, underPlayerStart);
    expect(tapSlice).toContain("Skip intro");

    // Verify CSS layering: video (1) < buffering (3) < captions (4) < toolbar (6) < tap/error (10)
    // and 2-column 44px-tall caption menu items on narrow phones.
    expect(css).toMatch(/\.videoToolbar\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?z-index:\s*6;/);
    expect(css).toMatch(/\.tapOverlay\s*\{[\s\S]*?z-index:\s*10;/);
    expect(css).toMatch(/\.errorOverlay\s*\{[\s\S]*?z-index:\s*10;/);
    expect(css).toMatch(/\.toolbarButton\s*\{[\s\S]*?min-width:\s*44px;[\s\S]*?min-height:\s*44px;[\s\S]*?height:\s*44px;/);
    expect(css).toMatch(/\.captionMenu\s*\{[\s\S]*?max-height:\s*calc\(var\(--ww-frame-h,[\s\S]*?overflow-y:\s*auto;[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    expect(css).toMatch(/\.captionMenuItem\s*\{[\s\S]*?min-height:\s*44px;/);
  });
});

describe("player state decision helpers (watchShared)", () => {
  it("decideVideoSourceLoad sets src OR calls load() (never both per swap)", () => {
    // Initial preload on mount (currentSrc is null): sets src only (setting src runs load algorithm once)
    expect(
      decideVideoSourceLoad({
        currentSrc: null,
        nextSrc: "https://cdn.example.test/main.mp4",
        seekTo: null,
        readyState: 0,
        hasError: false,
      }),
    ).toEqual({
      shouldSetSrc: true,
      shouldCallLoad: false,
      nextPendingSeek: null,
      immediateSeek: null,
    });

    // Start fresh with no intro when main is already loaded and metadata is ready: no reload!
    expect(
      decideVideoSourceLoad({
        currentSrc: "https://cdn.example.test/main.mp4",
        nextSrc: "https://cdn.example.test/main.mp4",
        seekTo: 0,
        readyState: 1,
        hasError: false,
      }),
    ).toEqual({
      shouldSetSrc: false,
      shouldCallLoad: false,
      nextPendingSeek: null,
      immediateSeek: 0,
    });

    // Resume on same src before metadata loaded: queues pendingSeek without reloading
    expect(
      decideVideoSourceLoad({
        currentSrc: "https://cdn.example.test/main.mp4",
        nextSrc: "https://cdn.example.test/main.mp4",
        seekTo: 180,
        readyState: 0,
        hasError: false,
      }),
    ).toEqual({
      shouldSetSrc: false,
      shouldCallLoad: false,
      nextPendingSeek: 180,
      immediateSeek: null,
    });

    // Start with intro -> swaps src once from preloaded main to intro without double load()
    expect(
      decideVideoSourceLoad({
        currentSrc: "https://cdn.example.test/main.mp4",
        nextSrc: "https://cdn.example.test/intro.mp4",
        seekTo: 0,
        readyState: 1,
        hasError: false,
      }),
    ).toEqual({
      shouldSetSrc: true,
      shouldCallLoad: false,
      nextPendingSeek: 0,
      immediateSeek: null,
    });

    // View switch (full -> phone): swaps src once without double load() and queues current position
    expect(
      decideVideoSourceLoad({
        currentSrc: "https://cdn.example.test/main.mp4",
        nextSrc: "https://cdn.example.test/main-vertical.mp4",
        seekTo: 245,
        readyState: 4,
        hasError: false,
      }),
    ).toEqual({
      shouldSetSrc: true,
      shouldCallLoad: false,
      nextPendingSeek: 245,
      immediateSeek: null,
    });

    // Same src while in error state (Start or Try again): calls load() without re-setting src
    expect(
      decideVideoSourceLoad({
        currentSrc: "https://cdn.example.test/main.mp4",
        nextSrc: "https://cdn.example.test/main.mp4",
        seekTo: 245,
        readyState: 0,
        hasError: true,
      }),
    ).toEqual({
      shouldSetSrc: false,
      shouldCallLoad: true,
      nextPendingSeek: 245,
      immediateSeek: null,
    });

    // Force reload (e.g. after 15s buffering stall) on same src: calls load() once
    expect(
      decideVideoSourceLoad({
        currentSrc: "https://cdn.example.test/main.mp4",
        nextSrc: "https://cdn.example.test/main.mp4",
        seekTo: 300,
        readyState: 2,
        hasError: false,
        forceReload: true,
      }),
    ).toEqual({
      shouldSetSrc: false,
      shouldCallLoad: true,
      nextPendingSeek: 300,
      immediateSeek: null,
    });
  });

  it("positionForViewSwitch preserves pendingSeek or trackedTime before new metadata loads", () => {
    // Rapid second view switch while pendingSeek is still queued and video.currentTime is 0
    expect(
      positionForViewSwitch({
        currentTime: 0,
        readyState: 0,
        pendingSeek: 420,
        trackedTime: 420,
      }),
    ).toBe(420);

    // Even if readyState >= 1, an unapplied pendingSeek wins over currentTime = 0
    expect(
      positionForViewSwitch({
        currentTime: 0,
        readyState: 1,
        pendingSeek: 315,
        trackedTime: 300,
      }),
    ).toBe(315);

    // No pendingSeek, readyState < 1 -> falls back to trackedTime instead of 0
    expect(
      positionForViewSwitch({
        currentTime: 0,
        readyState: 0,
        pendingSeek: null,
        trackedTime: 275,
      }),
    ).toBe(275);

    // Normal switch after metadata is loaded -> uses currentTime
    expect(
      positionForViewSwitch({
        currentTime: 512.4,
        readyState: 4,
        pendingSeek: null,
        trackedTime: 510,
      }),
    ).toBe(512.4);

    // Non-finite currentTime falls back safely to trackedTime (or 0)
    expect(
      positionForViewSwitch({
        currentTime: Number.NaN,
        readyState: 4,
        pendingSeek: null,
        trackedTime: 90,
      }),
    ).toBe(90);
    expect(
      positionForViewSwitch({
        currentTime: Number.NaN,
        readyState: 0,
        pendingSeek: null,
        trackedTime: -5,
      }),
    ).toBe(0);

    // Accidental 0 or < 1s video.currentTime when trackedTime or verifyResumeTarget > 1s uses larger tracked value
    expect(
      positionForViewSwitch({
        currentTime: 0,
        readyState: 4,
        pendingSeek: null,
        trackedTime: 320,
      }),
    ).toBe(320);
    expect(
      positionForViewSwitch({
        currentTime: 0.4,
        readyState: 4,
        pendingSeek: null,
        trackedTime: 185,
      }),
    ).toBe(185);
    expect(
      positionForViewSwitch({
        currentTime: 0.2,
        readyState: 2,
        pendingSeek: null,
        trackedTime: 0,
        verifyResumeTarget: 450,
      }),
    ).toBe(450);
    expect(
      positionForViewSwitch({
        currentTime: 0,
        readyState: 2,
        pendingSeek: 0,
        trackedTime: 240,
        verifyResumeTarget: 310,
      }),
    ).toBe(310);

    // Legitimately near 0:00 when trackedTime and verifyResumeTarget are also <= 1s
    expect(
      positionForViewSwitch({
        currentTime: 0.5,
        readyState: 4,
        pendingSeek: null,
        trackedTime: 0.5,
      }),
    ).toBe(0.5);
  });

  it("shouldIgnorePlayRejection ignores stale rejections after source changes", () => {
    expect(
      shouldIgnorePlayRejection(
        "https://cdn.example.test/intro.mp4",
        "https://cdn.example.test/main.mp4",
      ),
    ).toBe(true);
    expect(
      shouldIgnorePlayRejection(
        "https://cdn.example.test/main.mp4",
        "https://cdn.example.test/main-vertical.mp4",
      ),
    ).toBe(true);
    expect(shouldIgnorePlayRejection(null, "https://cdn.example.test/main.mp4")).toBe(true);
    expect(
      shouldIgnorePlayRejection(
        "https://cdn.example.test/main.mp4",
        "https://cdn.example.test/main.mp4",
      ),
    ).toBe(false);
  });

  it("decideTapToContinueAction and decideWatchdogTripAction respect readyState >= 3 buffering guard and 2 auto-reload cap", () => {
    // Normal paused video -> play()
    expect(
      decideTapToContinueAction({
        hasError: false,
        watchdogTripped: false,
        paused: true,
        readyState: 4,
      }),
    ).toBe("play");
    // Watchdog tripped while paused -> play()
    expect(
      decideTapToContinueAction({
        hasError: false,
        watchdogTripped: true,
        paused: true,
        readyState: 4,
      }),
    ).toBe("play");
    // Watchdog tripped while un-paused in ordinary buffering (readyState < 3) -> play(), NOT reload
    expect(
      decideTapToContinueAction({
        hasError: false,
        watchdogTripped: true,
        paused: false,
        readyState: 2,
      }),
    ).toBe("play");
    expect(
      decideTapToContinueAction({
        hasError: false,
        watchdogTripped: true,
        paused: false,
        readyState: 1,
      }),
    ).toBe("play");
    // Watchdog tripped while un-paused with data buffered (readyState >= 3, frozen) -> reload
    expect(
      decideTapToContinueAction({
        hasError: false,
        watchdogTripped: true,
        paused: false,
        readyState: 3,
      }),
    ).toBe("reload");
    expect(
      decideTapToContinueAction({
        hasError: false,
        watchdogTripped: true,
        paused: false,
        readyState: 4,
      }),
    ).toBe("reload");
    // Element in error state -> reload regardless of readyState
    expect(
      decideTapToContinueAction({
        hasError: true,
        watchdogTripped: false,
        paused: true,
        readyState: 0,
      }),
    ).toBe("reload");

    // First consecutive watchdog trip -> show "Tap to continue"
    expect(
      decideWatchdogTripAction({ consecutiveTrips: 1, readyState: 4, autoReloadCount: 0 }),
    ).toBe("show_tap");
    // Second consecutive trip during ordinary buffering (readyState < 3) -> show_tap, do NOT reload
    expect(
      decideWatchdogTripAction({ consecutiveTrips: 2, readyState: 2, autoReloadCount: 0 }),
    ).toBe("show_tap");
    // Second consecutive trip with readyState >= 3 and autoReloadCount < 2 -> automatic reload
    expect(
      decideWatchdogTripAction({ consecutiveTrips: 2, readyState: 3, autoReloadCount: 0 }),
    ).toBe("reload");
    expect(
      decideWatchdogTripAction({ consecutiveTrips: 2, readyState: 4, autoReloadCount: 1 }),
    ).toBe("reload");
    // After two automatic reloads without real progress (autoReloadCount >= 2) -> stall_error ("Try again" card)
    expect(
      decideWatchdogTripAction({ consecutiveTrips: 2, readyState: 4, autoReloadCount: 2 }),
    ).toBe("stall_error");
    expect(
      decideWatchdogTripAction({ consecutiveTrips: 2, readyState: 2, autoReloadCount: 2 }),
    ).toBe("stall_error");
  });

  it("shouldShowTapToContinue shows whenever intro/main is paused (or watchdog tripped), not ended, and not in error", () => {
    expect(shouldShowTapToContinue({ phase: "intro", paused: true, ended: false, hasError: false })).toBe(true);
    expect(shouldShowTapToContinue({ phase: "main", paused: true, ended: false, hasError: false })).toBe(true);
    expect(
      shouldShowTapToContinue({
        phase: "main",
        paused: false,
        ended: false,
        hasError: false,
        watchdogTriggered: true,
      }),
    ).toBe(true);
    expect(shouldShowTapToContinue({ phase: "main", paused: false, ended: false, hasError: false })).toBe(false);
    expect(shouldShowTapToContinue({ phase: "main", paused: true, ended: true, hasError: false })).toBe(false);
    expect(shouldShowTapToContinue({ phase: "main", paused: true, ended: false, hasError: true })).toBe(false);
    expect(shouldShowTapToContinue({ phase: "ready", paused: true, ended: false, hasError: false })).toBe(false);
    expect(shouldShowTapToContinue({ phase: "ended", paused: true, ended: true, hasError: false })).toBe(false);
  });

  it("shouldTriggerPlaybackWatchdog fires only after 8 seconds of stuck visible unpaused playback", () => {
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: false,
        ended: false,
        pageVisible: true,
        hasError: false,
        nowMs: 17_999,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(false);

    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: false,
        ended: false,
        pageVisible: true,
        hasError: false,
        nowMs: 18_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(true);

    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "intro",
        paused: false,
        ended: false,
        pageVisible: true,
        hasError: false,
        nowMs: 20_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(true);

    // Paused, ended, hidden, error, ready, or null timestamp never triggers watchdog
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: true,
        ended: false,
        pageVisible: true,
        hasError: false,
        nowMs: 25_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(false);
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: false,
        ended: true,
        pageVisible: true,
        hasError: false,
        nowMs: 25_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(false);
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: false,
        ended: false,
        pageVisible: false,
        hasError: false,
        nowMs: 25_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(false);
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: false,
        ended: false,
        pageVisible: true,
        hasError: true,
        nowMs: 25_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(false);
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "ready",
        paused: false,
        ended: false,
        pageVisible: true,
        hasError: false,
        nowMs: 25_000,
        lastProgressAtMs: 10_000,
      }),
    ).toBe(false);
    expect(
      shouldTriggerPlaybackWatchdog({
        phase: "main",
        paused: false,
        ended: false,
        pageVisible: true,
        hasError: false,
        nowMs: 25_000,
        lastProgressAtMs: null,
      }),
    ).toBe(false);
  });

  it("effectiveOfferTopPx computes resting top immediately during slide-up transform animation", () => {
    // Drawer starts off-screen at translateY(100%): rectTop=844, rectHeight=120, viewportHeight=844 -> resting top is 724
    expect(effectiveOfferTopPx({ rectTop: 844, rectHeight: 120, viewportHeight: 844 })).toBe(724);
    // Mid-animation: rectTop=790 -> still uses resting top 724 so captions lift at once
    expect(effectiveOfferTopPx({ rectTop: 790, rectHeight: 120, viewportHeight: 844 })).toBe(724);
    // Settled at bottom: rectTop=724 -> returns 724
    expect(effectiveOfferTopPx({ rectTop: 724, rectHeight: 120, viewportHeight: 844 })).toBe(724);
    // Zero or invalid height -> null
    expect(effectiveOfferTopPx({ rectTop: 724, rectHeight: 0, viewportHeight: 844 })).toBeNull();
  });

  it("evaluateAutoResume allows at most one automatic resume per 5 seconds and waits for playing", () => {
    // First pause while visible -> resume
    expect(
      evaluateAutoResume({
        phase: "main",
        ended: false,
        hasError: false,
        pageHidden: false,
        autoResumePending: false,
        lastAutoResumeAtMs: null,
        nowMs: 10_000,
      }),
    ).toBe("resume");

    // Second pause before `playing` cleared pending flag -> tap
    expect(
      evaluateAutoResume({
        phase: "main",
        ended: false,
        hasError: false,
        pageHidden: false,
        autoResumePending: true,
        lastAutoResumeAtMs: 10_000,
        nowMs: 20_000,
      }),
    ).toBe("tap");

    // Even after `playing` cleared pending, a second pause within 5 seconds -> tap
    expect(
      evaluateAutoResume({
        phase: "main",
        ended: false,
        hasError: false,
        pageHidden: false,
        autoResumePending: false,
        lastAutoResumeAtMs: 10_000,
        nowMs: 14_999,
      }),
    ).toBe("tap");

    // At 5 seconds after previous auto-resume and not pending -> resume allowed again
    expect(
      evaluateAutoResume({
        phase: "intro",
        ended: false,
        hasError: false,
        pageHidden: false,
        autoResumePending: false,
        lastAutoResumeAtMs: 10_000,
        nowMs: 15_000,
      }),
    ).toBe("resume");

    // Hidden tab -> tap
    expect(
      evaluateAutoResume({
        phase: "main",
        ended: false,
        hasError: false,
        pageHidden: true,
        autoResumePending: false,
        lastAutoResumeAtMs: null,
        nowMs: 10_000,
      }),
    ).toBe("tap");

    // Ready / ended / error -> ignore
    expect(
      evaluateAutoResume({
        phase: "ready",
        ended: false,
        hasError: false,
        pageHidden: false,
        autoResumePending: false,
        lastAutoResumeAtMs: null,
        nowMs: 10_000,
      }),
    ).toBe("ignore");
    expect(
      evaluateAutoResume({
        phase: "main",
        ended: true,
        hasError: false,
        pageHidden: false,
        autoResumePending: false,
        lastAutoResumeAtMs: null,
        nowMs: 10_000,
      }),
    ).toBe("ignore");
    expect(
      evaluateAutoResume({
        phase: "main",
        ended: false,
        hasError: true,
        pageHidden: false,
        autoResumePending: false,
        lastAutoResumeAtMs: null,
        nowMs: 10_000,
      }),
    ).toBe("ignore");
  });

  it("isFatalPlayError distinguishes media/load errors from autoplay blocks", () => {
    expect(isFatalPlayError({ hasVideoError: true, rejectionName: "AbortError" })).toBe(true);
    expect(isFatalPlayError({ hasVideoError: false, rejectionName: "NotSupportedError" })).toBe(true);
    expect(isFatalPlayError({ hasVideoError: false, rejectionName: "NotAllowedError" })).toBe(false);
    expect(isFatalPlayError({ hasVideoError: false, rejectionName: "AbortError" })).toBe(false);
  });

  it("heals expected position on normal timeupdate even across large gaps, while snapping back unexpected seeks", () => {
    // Frozen/throttled tab jumped 120 seconds with NO seeking event: heals to 180
    expect(
      nextExpectedPositionOnTimeUpdate({
        currentTime: 180,
        expectedPosition: 60,
        isSeeking: false,
        seekingSinceLastTimeUpdate: false,
      }),
    ).toBe(180);

    // Seeking is currently active: keep expected position
    expect(
      nextExpectedPositionOnTimeUpdate({
        currentTime: 300,
        expectedPosition: 60,
        isSeeking: true,
        seekingSinceLastTimeUpdate: false,
      }),
    ).toBe(60);

    // A seeking event fired since the previous timeupdate: keep expected position
    expect(
      nextExpectedPositionOnTimeUpdate({
        currentTime: 300,
        expectedPosition: 60,
        isSeeking: false,
        seekingSinceLastTimeUpdate: true,
      }),
    ).toBe(60);

    // Deliberate seek is always allowed
    expect(
      decideSeekHandling({ targetSeconds: 600, expectedSeconds: 0, deliberateSeek: true }),
    ).toEqual({ action: "allow" });

    // Non-deliberate seek > 1.5s forward or backward snaps back
    expect(
      decideSeekHandling({ targetSeconds: 200, expectedSeconds: 60, deliberateSeek: false }),
    ).toEqual({ action: "snap_back", snapTo: 60 });
    expect(
      decideSeekHandling({ targetSeconds: 10, expectedSeconds: 60, deliberateSeek: false }),
    ).toEqual({ action: "snap_back", snapTo: 60 });

    // Small drift within 1.5s is allowed
    expect(
      decideSeekHandling({ targetSeconds: 61, expectedSeconds: 60, deliberateSeek: false }),
    ).toEqual({ action: "allow" });
  });

  it("verifies iOS/Safari resume seeks (> 2s drift), throttles final POSTs & localStorage writes, and computes caption overlap lift", () => {
    expect(shouldReapplyResumeSeek(120, 120)).toBe(false);
    expect(shouldReapplyResumeSeek(118, 120)).toBe(false);
    expect(shouldReapplyResumeSeek(122, 120)).toBe(false);
    expect(shouldReapplyResumeSeek(0, 120)).toBe(true);
    expect(shouldReapplyResumeSeek(117.5, 120)).toBe(true);
    expect(shouldReapplyResumeSeek(122.5, 120)).toBe(true);
    expect(shouldReapplyResumeSeek(5, null)).toBe(false);
    expect(shouldReapplyResumeSeek(5, 0)).toBe(false);

    expect(shouldSendClientFinalProgress(10_000, null)).toBe(true);
    expect(shouldSendClientFinalProgress(14_999, 10_000)).toBe(false);
    expect(shouldSendClientFinalProgress(15_000, 10_000)).toBe(true);

    expect(shouldWriteLocalPosition(10_000, null)).toBe(true);
    expect(shouldWriteLocalPosition(14_999, 10_000, false)).toBe(false);
    expect(shouldWriteLocalPosition(14_999, 10_000, true)).toBe(true);
    expect(shouldWriteLocalPosition(15_000, 10_000, false)).toBe(true);

    // No offer -> base bottom offset (16px full, 20px phone)
    expect(
      computeCaptionBottomPx({ frameBottom: 600, frameHeight: 400, offerTop: null, isPhoneFrame: false }),
    ).toBe(16);
    expect(
      computeCaptionBottomPx({ frameBottom: 600, frameHeight: 600, offerTop: null, isPhoneFrame: true }),
    ).toBe(20);

    // Offer open with zero overlap -> normal base offset (not fixed 136px)
    expect(
      computeCaptionBottomPx({ frameBottom: 500, frameHeight: 400, offerTop: 700, isPhoneFrame: false }),
    ).toBe(16);
    expect(
      computeCaptionBottomPx({ frameBottom: 700, frameHeight: 600, offerTop: 700, isPhoneFrame: true }),
    ).toBe(20);

    // Offer overlaps bottom 64px of frame -> 64 + 12 = 76px
    expect(
      computeCaptionBottomPx({ frameBottom: 764, frameHeight: 600, offerTop: 700, isPhoneFrame: true }),
    ).toBe(76);
  });

  it("navigates caption menu indices cleanly and toggles between phone and full views", () => {
    expect(nextMenuIndex(0, 4, "ArrowDown")).toBe(1);
    expect(nextMenuIndex(3, 4, "ArrowDown")).toBe(0);
    expect(nextMenuIndex(0, 4, "ArrowUp")).toBe(3);
    expect(nextMenuIndex(2, 4, "ArrowUp")).toBe(1);
    expect(nextMenuIndex(2, 4, "Home")).toBe(0);
    expect(nextMenuIndex(0, 4, "End")).toBe(3);
    expect(nextMenuIndex(0, 4, "Enter")).toBeNull();
    expect(nextMenuIndex(0, 0, "ArrowDown")).toBeNull();

    expect(oppositeWatchView("full")).toBe("phone");
    expect(oppositeWatchView("phone")).toBe("full");
  });
});

describe("GET /webinar/w/[token]", () => {
  it("sets httpOnly wb_watch cookie and redirects 303 to /webinar/watch without token in redirect URL", async () => {
    const res = await tokenRedirectGet(
      new NextRequest(`https://chat.robbooker.com/webinar/w/${VALID_TOKEN}`),
      { params: Promise.resolve({ token: VALID_TOKEN }) },
    );
    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location).toBe("https://chat.robbooker.com/webinar/watch");
    expect(location).not.toContain(VALID_TOKEN);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");

    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${WATCH_COOKIE_NAME}=${VALID_TOKEN}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(cookie).toContain("Max-Age=5184000");
  });

  it("sets no cookie for an invalid token and redirects to /webinar/watch", async () => {
    for (const bad of ["short", "A".repeat(64), `${VALID_TOKEN}0`, "not-a-valid-token!"]) {
      const res = await tokenRedirectGet(
        new NextRequest(`https://chat.robbooker.com/webinar/w/${encodeURIComponent(bad)}`),
        { params: Promise.resolve({ token: bad }) },
      );
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("https://chat.robbooker.com/webinar/watch");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("watch state API", () => {
  it("returns 401 without a cookie, with an unknown token, or with a flagged registration", async () => {
    const noCookie = await watchStateGet(new NextRequest("https://chat.robbooker.com/api/webinar/watch/state"));
    expect(noCookie.status).toBe(401);
    expect(noCookie.headers.get("cache-control")).toBe("no-store");
    expect(await noCookie.json()).toEqual({ ok: false });

    const unknownReq = new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
      headers: { cookie: `${WATCH_COOKIE_NAME}=${UNKNOWN_TOKEN}` },
    });
    expect((await watchStateGet(unknownReq)).status).toBe(401);

    const flaggedReq = new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
      headers: { cookie: `${WATCH_COOKIE_NAME}=${FLAGGED_TOKEN}` },
    });
    expect((await watchStateGet(flaggedReq)).status).toBe(401);
  });

  it("omits video and offer URLs before the premiere, includes viewerKey, and returns media after", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    const expectedViewerKey = computeViewerKey("row-1");
    expect(expectedViewerKey).toMatch(/^[0-9a-f]{12}$/);
    expect(VALID_TOKEN).not.toContain(expectedViewerKey);

    const before = await getWatchStateReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T16:59:00Z"),
    });
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      ok: true,
      premiered: false,
      viewerKey: expectedViewerKey,
      serverNowIso: "2026-12-16T16:59:00.000Z",
      startsAtIso: "2026-12-16T17:00:00Z",
    });
    const beforeJson = JSON.stringify(before.body);
    expect(beforeJson).not.toContain("cdn.example.test");
    expect(beforeJson).not.toContain("main-vertical");
    expect(beforeJson).not.toContain("mainVideoVerticalUrl");
    expect(beforeJson).not.toContain("offerAtSecondsVertical");
    expect(beforeJson).not.toContain("captions");
    expect(beforeJson).not.toContain(".vtt");
    expect(beforeJson).not.toContain("club.example.test");
    expect(beforeJson).not.toContain(VALID_TOKEN);

    fake.rows[0].max_position_seconds = 320;
    const after = await getWatchStateReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:00:00Z"),
    });
    expect(after.status).toBe(200);
    expect(after.body).toEqual({
      ok: true,
      premiered: true,
      viewerKey: expectedViewerKey,
      serverNowIso: "2026-12-16T17:00:00.000Z",
      startsAtIso: "2026-12-16T17:00:00Z",
      introVideoUrl: "https://cdn.example.test/intro.mp4",
      introVideoVerticalUrl: "https://cdn.example.test/intro-vertical.mp4",
      mainVideoUrl: "https://cdn.example.test/main.mp4",
      mainVideoVerticalUrl: "https://cdn.example.test/main-vertical.mp4",
      offerAtSeconds: 1800,
      offerAtSecondsVertical: 1650,
      offerUrl: "https://club.example.test/offer",
      offerLabel: "Join the Booker Stock Club for $1",
      offerNotice: null,
      offerEndsInMs: null,
      pricesAtSeconds: 1800,
      captions: MEDIA_CONFIG.captions,
      resumeSeconds: 320,
    });
    expect("allowSeekAhead" in after.body).toBe(false);
  });

  it("enforces per-IP 60 req/min rate limit across /api/webinar/watch/* routes", async () => {
    const ip = "198.51.100.42";
    for (let i = 0; i < 60; i++) {
      const res = await watchStateGet(
        new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
          headers: { "x-forwarded-for": ip, cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
        }),
      );
      expect(res.status).toBe(200);
    }

    const limitedState = await watchStateGet(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/state", {
        headers: { "x-forwarded-for": ip, cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
      }),
    );
    expect(limitedState.status).toBe(429);
    expect(limitedState.headers.get("cache-control")).toBe("no-store");

    const limitedProgress = await watchProgressPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/progress", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": ip,
          cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}`,
        },
        body: JSON.stringify({ position: 10 }),
      }),
    );
    expect(limitedProgress.status).toBe(429);

    const limitedOffer = await watchOfferClickPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/offer-click", {
        method: "POST",
        headers: { "x-forwarded-for": ip, cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
      }),
    );
    expect(limitedOffer.status).toBe(429);
  });
});

describe("watch progress & offer-click APIs", () => {
  it("refuses progress with 409 before the premiere, clamps, conditionally raises max, sets first_watched_at once, supports final:true at 2s, and does not consume limiter on failed writes", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    let nowMs = Date.parse("2026-12-16T16:00:00Z");
    const limiter = createProgressRateLimiter({ now: () => nowMs });

    const pre = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 60 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(pre.status).toBe(409);

    // Move past premiere.
    nowMs = Date.parse("2026-12-16T17:05:00Z");

    const badPos = await postWatchProgressReply(
      VALID_TOKEN,
      { position: Number.NaN },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(badPos.status).toBe(400);

    // Failed write returns 503 and does NOT consume the 10-second limiter.
    fake.failNextUpdateOnce();
    const failed = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 120 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(failed.status).toBe(503);

    // Immediate retry succeeds (proving the failed write did not consume the limiter).
    const first = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 120.8 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(first).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 120 } });
    const firstWatchedAt = fake.rows[0].first_watched_at;
    expect(firstWatchedAt).toBe("2026-12-16T17:05:00.000Z");
    expect(fake.rows[0].max_position_seconds).toBe(120);

    // Within 1s: even final:true is skipped.
    nowMs += 1_000;
    const tooSoonFinal = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 150, final: true },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(tooSoonFinal).toEqual({ status: 200, body: { ok: true, skipped: true } });
    expect(fake.rows[0].max_position_seconds).toBe(120);

    // At 2s: regular write is still skipped, but final:true goes through!
    nowMs += 1_000;
    const regularTooSoon = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 150 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(regularTooSoon).toEqual({ status: 200, body: { ok: true, skipped: true } });

    const finalSave = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 185, final: true },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(finalSave).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 185 } });
    expect(fake.rows[0].max_position_seconds).toBe(185);
    expect(fake.rows[0].first_watched_at).toBe(firstWatchedAt);

    // After 10s with lower position (-10 clamps to 0): max_position_seconds stays 185, first_watched_at unchanged.
    nowMs += 10_000;
    const lower = await postWatchProgressReply(
      VALID_TOKEN,
      { position: -10 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(lower).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 185 } });
    expect(fake.rows[0].max_position_seconds).toBe(185);
    expect(fake.rows[0].first_watched_at).toBe(firstWatchedAt);
    expect(fake.rows[0].last_watched_at).toBe(new Date(nowMs).toISOString());

    // After 10s with position > 43200: clamps to 43200.
    nowMs += 11_000;
    const high = await postWatchProgressReply(
      VALID_TOKEN,
      { position: 99999 },
      { config: PUBLIC_CONFIG, store, rateLimiter: limiter, now: () => new Date(nowMs) },
    );
    expect(high).toEqual({ status: 200, body: { ok: true, maxPositionSeconds: 43200 } });
    expect(fake.rows[0].max_position_seconds).toBe(43200);
    expect(fake.rows[0].first_watched_at).toBe(firstWatchedAt);
  });

  it("enforces cookie auth and origin check on POST /api/webinar/watch/progress and offer-click", async () => {
    hoisted.originAllowed = false;
    const blockedProgress = await watchProgressPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/progress", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
        body: JSON.stringify({ position: 50 }),
      }),
    );
    expect(blockedProgress.status).toBe(403);

    const blockedOffer = await watchOfferClickPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/offer-click", {
        method: "POST",
        headers: { cookie: `${WATCH_COOKIE_NAME}=${VALID_TOKEN}` },
      }),
    );
    expect(blockedOffer.status).toBe(403);

    hoisted.originAllowed = true;
    const noCookieOffer = await watchOfferClickPost(
      new NextRequest("https://chat.robbooker.com/api/webinar/watch/offer-click", { method: "POST" }),
    );
    expect(noCookieOffer.status).toBe(401);
  });

  it("refuses offer-click before premiere (409) and records offer_clicked_at once after premiere", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    const pre = await postWatchOfferClickReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      store,
      now: () => new Date("2026-12-16T16:59:59Z"),
    });
    expect(pre.status).toBe(409);
    expect(fake.rows[0].offer_clicked_at).toBeNull();

    const first = await postWatchOfferClickReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:35:00Z"),
    });
    expect(first).toEqual({ status: 200, body: { ok: true } });
    expect(fake.rows[0].offer_clicked_at).toBe("2026-12-16T17:35:00.000Z");

    const second = await postWatchOfferClickReply(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:40:00Z"),
    });
    expect(second).toEqual({ status: 200, body: { ok: true } });
    expect(fake.rows[0].offer_clicked_at).toBe("2026-12-16T17:35:00.000Z");
  });
});

describe("WebinarWatchPage render", () => {
  it("renders the no-access view when there is no cookie and sets noindex + no-referrer metadata", async () => {
    hoisted.cookieToken = undefined;
    const html = renderToStaticMarkup(await WebinarWatchPage());
    expect(html).toContain("Open your briefing from your email");
    expect(html).toContain("Register for free");
    expect(html).toContain('href="/webinar"');
    expect(html).toContain(WEBINAR_RISK_DISCLOSURE);
    expect(watchMetadata.robots).toEqual({ index: false, follow: false });
    expect(watchMetadata.referrer).toBe("no-referrer");
  });

  it("before the premiere renders the waiting room and leaks NO video or offer URLs even when configured", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    Object.assign(SECOND_PAYCHECK_WEBINAR, PUBLIC_CONFIG);
    Object.assign(SECOND_PAYCHECK_MEDIA, MEDIA_CONFIG);
    hoisted.cookieToken = VALID_TOKEN;

    const html = renderToStaticMarkup(await WebinarWatchPage());
    expect(html).toContain("Alice");
    expect(html).toContain("This page opens the briefing automatically when the countdown ends.");
    expect(html).toContain("Add it to your calendar");
    expect(html).toContain(WEBINAR_RISK_DISCLOSURE);
    expect(html).not.toContain("cdn.example.test");
    expect(html).not.toContain("club.example.test");
    expect(html).not.toContain(VALID_TOKEN);
  });

  it("after the premiere renders preparation notice when mainVideoUrl is null and Start/Continue when ready", async () => {
    const store = supabaseWebinarWatchStore(fake.db);
    const notReadyData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: { ...MEDIA_CONFIG, mainVideoUrl: null },
      store,
      now: () => new Date("2026-12-16T17:05:00Z"),
    });
    const notReadyHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: notReadyData }));
    expect(notReadyHtml).toContain("The briefing is being prepared. Please check back shortly.");
    expect(notReadyHtml).not.toContain("<video");

    const readyData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:05:00Z"),
    });
    const readyHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: readyData }));
    expect(readyHtml).toContain("Start the briefing");
    expect(readyHtml).not.toContain("Continue the briefing");
    expect(readyHtml).not.toContain("Start from the beginning");
    expect(readyHtml).toContain("Watching on a phone? Phone view is made for your screen.");
    expect(readyHtml).toContain("Phone view");
    expect(readyHtml).toContain("Full view");
    expect(readyHtml).toContain('role="group"');
    expect(readyHtml).toContain('aria-pressed=');
    expect(readyHtml).toContain('aria-label="Captions"');
    expect(readyHtml).toContain("Captions: Off");
    expect(readyHtml).toContain("Captions: English");
    expect(readyHtml).toContain("Captions: Deutsch");
    expect(readyHtml).toContain("Captions: Español");
    expect((readyHtml.match(/<video\b/g) ?? []).length).toBe(1);
    expect(readyHtml).not.toMatch(/<video[^>]*\scontrols[\s>=]/);
    expect(readyHtml).not.toMatch(/<video[^>]*\ssrc=/);
    expect(readyHtml).toContain('x-webkit-airplay="deny"');
    // Playback toolbar must not render before Start (ready screen keeps its controls under Start).
    expect(readyHtml).not.toContain('role="toolbar"');

    const noVerticalData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: {
        ...MEDIA_CONFIG,
        mainVideoVerticalUrl: null,
        offerAtSecondsVertical: null,
        captions: [],
      },
      store,
      now: () => new Date("2026-12-16T17:05:00Z"),
    });
    const noVerticalHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: noVerticalData }));
    expect(noVerticalHtml).not.toContain("Phone view");
    expect(noVerticalHtml).not.toContain("Full view");
    expect(noVerticalHtml).not.toContain("Watching on a phone?");
    expect(noVerticalHtml).not.toContain('aria-label="Captions"');
    expect(noVerticalHtml).not.toContain("Captions: Off");

    fake.rows[0].max_position_seconds = 1850;
    const resumeData = await resolveWatchPageData(VALID_TOKEN, {
      config: PUBLIC_CONFIG,
      media: MEDIA_CONFIG,
      store,
      now: () => new Date("2026-12-16T17:35:00Z"),
    });
    const resumeHtml = renderToStaticMarkup(createElement(WebinarWatch, { initialData: resumeData }));
    expect(resumeHtml).toContain("Continue the briefing");
    expect(resumeHtml).not.toContain("Continue where you left off");
    expect(resumeHtml).not.toContain("Start from the beginning");
    expect(resumeHtml).toContain("Ready to join the Booker Stock Club?");
    expect(resumeHtml).toContain("Join the Booker Stock Club for $1");
    expect(resumeHtml).toContain('role="region"');
    expect(resumeHtml).toContain('aria-label="Booker Stock Club offer"');
    // Members are sent to the page that checks who they are, never straight to the Inner Circle checkout.
    expect(resumeHtml).toMatch(/Already a member\?[^<]*<a href="\/chat\/upgrade" target="_blank" rel="noopener noreferrer">Add just the Inner Circle<\/a>/);
    expect(resumeHtml).not.toContain("buy.stripe.com");
  });

  it("first says only that the price in the video has ended, and names the new one, with the button and the line for members, once the video has made both offers", () => {
    const page = (resumeSeconds: number, offerLeft: number) => {
      const media = buildWatchMediaPayload(SECOND_PAYCHECK_MEDIA, { maxPositionSeconds: resumeSeconds }, offerLeft);
      const initialData = { access: true as const, premiered: true as const, viewerKey: "v", firstName: "Ann", slug: "s", title: "t", dateLabel: "d", timeLabel: null, durationMinutes: 8, watchPath: "/w", googleTagId: null, metaPixelId: null, serverNowIso: "2027-01-04T12:00:00Z", startsAtIso: "2026-12-18T17:00:00Z", ...media };
      return renderToStaticMarkup(createElement(WebinarWatch, { initialData }));
    };
    expect(page(300, 0)).not.toContain('aria-label="Booker Stock Club offer"');
    for (const early of [page(301, 0), page(395, 0)]) {
      expect(early).toContain("The special pricing in this video ended on 12/31/2026");
      expect(early).toContain("Keep watching for the new pricing.");
      expect(early).not.toContain("Ready to join the Booker Stock Club?");
      expect(early).not.toMatch(/\$99|\$299|a year|Renews automatically|Already a member\?/);
    }
    const offer = page(396, 0);
    for (const said of ["Ready to join the Booker Stock Club?", "The special pricing has ended. It&#x27;s now $99 a year. Add the Inner Circle for $299 a year.", "Join for $99 a year", "Renews automatically each year.", "Already a member?"]) expect(offer).toContain(said);
    expect(offer).not.toMatch(/Keep watching|ended on 12\/31\/2026/);
    expect(page(395, 60_000)).not.toContain('aria-label="Booker Stock Club offer"');
    expect(page(396, 60_000)).toContain("Already a member?");
  });
});
