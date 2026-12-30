import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as bellList from "@/app/tv/closing-bell/page";
import * as bellVideo from "@/app/tv/closing-bell/[slug]/page";
import * as divesList from "@/app/tv/deep-dives/page";
import * as divesVideo from "@/app/tv/deep-dives/[slug]/page";
import { CLOSING_BELL_SHOW, DEEP_DIVES_SHOW } from "@/content/tv/videoShows";
import { tvClock } from "@/lib/tv/episodes";
import { tvThumbnailUrl } from "@/lib/tv/stream";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));

const props = (slug: string) => ({ params: Promise.resolve({ slug }) });

afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockReset();
});

describe.each([
  { show: DEEP_DIVES_SHOW, list: divesList, video: divesVideo, tagline: "One stock question, followed all the way down." },
  { show: CLOSING_BELL_SHOW, list: bellList, video: bellVideo, tagline: "The trading day in about a minute." },
])("$show.name", ({ show, list, video: page, tagline }) => {
  const videos = show.videos;
  const newest = videos[0];

  it("has one route per video, newest first, with valid Stream ids and matching lengths", () => {
    expect(new Set(videos.map((d) => d.slug)).size).toBe(videos.length);
    expect(page.generateStaticParams()).toEqual(videos.map(({ slug }) => ({ slug })));
    for (const [index, dive] of videos.entries()) {
      expect(dive.slug).toMatch(/^[a-z0-9][a-z0-9-]{0,79}$/);
      expect(dive.streamUid).toMatch(/^[a-f0-9]{32}$/);
      expect(dive.posterTime).toBeLessThan(dive.durationSeconds);
      expect(dive.runtime).toBe(tvClock(dive.durationSeconds));
      expect(dive.disclosure).toContain("not investment advice");
      if (index) expect(Date.parse(dive.date)).toBeLessThanOrEqual(Date.parse(videos[index - 1].date));
    }
  });

  it("uses short canonical addresses and the selected poster for sharing", async () => {
    const image = tvThumbnailUrl(newest.streamUid, newest.posterTime, 1280);
    expect(list.metadata.title).toBe(`${show.name} | Rob Booker TV`);
    expect(list.metadata.description).toBe(tagline);
    expect(list.metadata.alternates?.canonical).toBe(`/${show.path}`);
    expect(list.metadata.openGraph).toMatchObject({ url: `/${show.path}`, images: [{ url: image }] });
    expect(list.metadata.twitter).toMatchObject({ images: [image] });
    for (const dive of videos) {
      const meta = await page.generateMetadata(props(dive.slug));
      const url = `/${show.path}/${dive.slug}`;
      const poster = tvThumbnailUrl(dive.streamUid, dive.posterTime, 1280);
      expect(meta.title).toContain(dive.title);
      expect(meta.description).toBe(dive.shortDescription);
      expect(meta.alternates?.canonical).toBe(url);
      expect(meta.openGraph).toMatchObject({ url, images: [{ url: poster }] });
      expect(meta.twitter).toMatchObject({ images: [poster] });
    }
  });

  it("returns a 404 for unknown videos", async () => {
    await expect(page.default(props("unknown-video"))).rejects.toThrow(/404|NEXT_NOT_FOUND/);
  });

  it.each(["list", "video"])("uses the TV access gate on the %s", async (which) => {
    const html = async () => renderToStaticMarkup(await (which === "list" ? list.default() : page.default(props(newest.slug))));
    vi.stubEnv("TV_AUDIENCE", "public");
    expect(await html()).toContain(newest.title);
    expect(auth).not.toHaveBeenCalled();
    vi.stubEnv("TV_AUDIENCE", "members");
    auth.mockResolvedValueOnce({ ok: false });
    expect(await html()).toContain("Sign in to watch");
    const member = { ok: true, user: { role: "user" }, access: { longboard: true }, serverSession: true };
    auth.mockResolvedValueOnce({ ...member, agent: { id: "a" } });
    expect(await html()).toContain("For Rob Booker members");
    auth.mockResolvedValueOnce(member);
    expect(await html()).toContain(newest.title);
  });
});

it("names a Closing Bell by its day, on the page and in the address", () => {
  const first = CLOSING_BELL_SHOW.videos.at(-1)!;
  expect([first.slug, first.date, first.runtime]).toEqual(["2026-12-30", "Wednesday, December 30, 2026", "1:17"]);
  for (const { slug, date } of CLOSING_BELL_SHOW.videos) expect(new Date(`${date} UTC`).toISOString().slice(0, 10)).toBe(slug);
});
