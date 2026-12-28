import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import DeepDivesPage, { metadata } from "@/app/tv/deep-dives/page";
import DeepDivePage, { generateMetadata, generateStaticParams } from "@/app/tv/deep-dives/[slug]/page";
import { DEEP_DIVES } from "@/content/tv/deepDives";
import { tvClock } from "@/lib/tv/episodes";
import { tvThumbnailUrl } from "@/lib/tv/stream";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));

const newest = DEEP_DIVES[0];
const props = (slug: string) => ({ params: Promise.resolve({ slug }) });

afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockReset();
});

describe("Deep Dives", () => {
  it("has one route per video, newest first, with valid Stream ids and matching lengths", () => {
    expect(new Set(DEEP_DIVES.map((d) => d.slug)).size).toBe(DEEP_DIVES.length);
    expect(generateStaticParams()).toEqual(DEEP_DIVES.map(({ slug }) => ({ slug })));
    for (const [index, dive] of DEEP_DIVES.entries()) {
      expect(dive.slug).toMatch(/^[a-z0-9][a-z0-9-]{0,79}$/);
      expect(dive.streamUid).toMatch(/^[a-f0-9]{32}$/);
      expect(dive.posterTime).toBeLessThan(dive.durationSeconds);
      expect(dive.runtime).toBe(tvClock(dive.durationSeconds));
      const seconds = Math.floor(dive.durationSeconds);
      expect(dive.duration).toBe(`PT${Math.floor(seconds / 60)}M${seconds % 60}S`);
      if (index) expect(Date.parse(dive.date)).toBeLessThanOrEqual(Date.parse(DEEP_DIVES[index - 1].date));
    }
  });

  it("uses short canonical addresses and the selected poster for sharing", async () => {
    const image = tvThumbnailUrl(newest.streamUid, newest.posterTime, 1280);
    expect(metadata.title).toContain("Deep Dives");
    expect(metadata.description).toBe("One stock question, followed all the way down.");
    expect(metadata.alternates?.canonical).toBe("/deep-dives");
    expect(metadata.openGraph).toMatchObject({ url: "/deep-dives", images: [{ url: image }] });
    expect(metadata.twitter).toMatchObject({ images: [image] });
    for (const dive of DEEP_DIVES) {
      const meta = await generateMetadata(props(dive.slug));
      const url = `/deep-dives/${dive.slug}`;
      const poster = tvThumbnailUrl(dive.streamUid, dive.posterTime, 1280);
      expect(meta.title).toContain(dive.title);
      expect(meta.description).toBe(dive.shortDescription);
      expect(meta.alternates?.canonical).toBe(url);
      expect(meta.openGraph).toMatchObject({ url, images: [{ url: poster }] });
      expect(meta.twitter).toMatchObject({ images: [poster] });
    }
  });

  it("returns a 404 for unknown videos", async () => {
    await expect(DeepDivePage(props("unknown-video"))).rejects.toThrow(/404|NEXT_NOT_FOUND/);
  });

  it.each(["list", "video"])("uses the TV access gate on the %s", async (page) => {
    const html = async () => renderToStaticMarkup(await (page === "list" ? DeepDivesPage() : DeepDivePage(props(newest.slug))));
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
