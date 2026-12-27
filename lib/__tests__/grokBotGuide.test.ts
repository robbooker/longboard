import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import GrokBotGuide, {
  GROK_BOT_GUIDE_STEPS,
  GROK_BOT_VIDEO,
  GrokBotVideoSpot,
} from "@/components/chat/yourAi/GrokBotGuide";

const ROOT = process.cwd();

describe("GrokBotGuide", () => {
  it("every picture referenced by the guide exists in public/chat/grok-bot/ and stays within size limits", () => {
    expect(GROK_BOT_GUIDE_STEPS.length).toBe(12);
    const seen = new Set<string>();
    let totalBytes = 0;

    for (const step of GROK_BOT_GUIDE_STEPS) {
      for (const pic of [step.computer, step.phone]) {
        expect(pic.src.startsWith("/chat/grok-bot/")).toBe(true);
        expect(pic.src.includes("-full-")).toBe(false);
        expect(pic.width).toBeGreaterThan(0);
        expect(pic.height).toBeGreaterThan(0);
        expect(pic.alt.trim().length).toBeGreaterThan(10);

        const fullPath = path.join(ROOT, "public", pic.src.replace(/^\/+/, ""));
        expect(existsSync(fullPath), `missing picture: ${fullPath}`).toBe(true);

        if (!seen.has(pic.src)) {
          seen.add(pic.src);
          const bytes = statSync(fullPath).size;
          expect(bytes, `${pic.src} should stay under 90 KB`).toBeLessThan(90 * 1024);
          totalBytes += bytes;
        }
      }
    }

    expect(totalBytes).toBeLessThan(1.6 * 1024 * 1024);
  });

  it("video spot renders the placeholder when null and a <video> when configured", () => {
    expect(GROK_BOT_VIDEO?.src).toMatch(/^https:\/\/customer-sviw2kuatq9gzfo3\.cloudflarestream\.com\/[0-9a-f]{32}\/downloads\/default\.mp4$/);
    for (const file of [GROK_BOT_VIDEO!.poster, GROK_BOT_VIDEO!.captions]) expect(statSync(path.join(ROOT, "public", file)).size, file).toBeGreaterThan(1000);
    const captions = readFileSync(path.join(ROOT, "public", GROK_BOT_VIDEO!.captions), "utf8");
    expect(captions.startsWith("WEBVTT\n\n")).toBe(true);
    expect(captions).not.toMatch(/\d\d:\d\d:\d\d,\d/);

    const emptyHtml = renderToStaticMarkup(createElement(GrokBotVideoSpot, { video: null }));
    expect(emptyHtml).toContain("The video is on its way. The steps below work today.");
    expect(emptyHtml).not.toContain("<video");

    const videoHtml = renderToStaticMarkup(
      createElement(GrokBotVideoSpot, {
        video: { src: "/chat/grok-bot/demo.mp4", poster: "/chat/grok-bot/poster.webp", captions: "/chat/grok-bot/demo.vtt" },
      }),
    );
    expect(videoHtml).toContain("<video");
    expect(videoHtml).toContain('controls=""');
    expect(videoHtml).toContain('playsInline=""');
    expect(videoHtml).toContain('preload="none"');
    expect(videoHtml).toContain('poster="/chat/grok-bot/poster.webp"');
    expect(videoHtml).toContain('src="/chat/grok-bot/demo.mp4"');
    expect(videoHtml).toContain('<track kind="captions" src="/chat/grok-bot/demo.vtt"');
    expect(videoHtml).not.toContain("The video is on its way.");
  });

  it("renders the member guide without hex colours, em dashes, or Rob/Astra notes", () => {
    const html = renderToStaticMarkup(createElement(GrokBotGuide));
    expect(html).toContain("Set up your Grok Bot");
    expect(html).toContain('href="/chat/your-bot"');
    expect(html).toContain("https://chat.robbooker.com/api/ai/mcp");
    expect(html).toContain("Paste the URL and the key. Skip the header if it shows one.");
    expect(html).not.toContain("—");
    expect(html).not.toContain("Astra");
    expect(html).not.toContain("admins only today");

    const css = readFileSync(path.join(ROOT, "components/chat/yourAi/GrokBotGuide.module.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toContain("@media");
    expect(css).toContain("container-type: inline-size");
  });
});
