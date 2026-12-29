// Paper Mono: message and interface text must reach 7:1 (WCAG AAA) on every paper it sits on, and
// every other colour it draws text in at least 4.5:1 (AA). This reads the colours that ship (the CSS
// files themselves, not a copy), like chatPaperTerminal.test.ts, and measures each pairing the WCAG
// way. It also checks the font is wired the way that keeps it out of everyone else's download.
// Run with CHAT_PALETTE_REPORT=1 to print every number.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_PALETTES, CHAT_THEME_VALUES } from "@/lib/chatTheme";
import { CHAT_HELPER_THEMES } from "@/lib/chatHelperActions";
import { CHAT_PAPER_FONT_CSS, CHAT_PAPER_FONT_URL, ensureChatPaperFont } from "@/lib/chatPaperFont";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const pageCss = read("components/chat/PublicChat.module.css");
const tableCss = read("components/chat/ChatGainersTable.module.css");

type Rgb = [number, number, number];
/** Every `selector { declarations }` in a stylesheet (nested @media blocks are not needed here). */
function rule(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  let found = false;
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1].trim().replace(/\s+/g, " ") !== selector) continue;
    found = true;
    for (const part of match[2].split(";")) {
      const at = part.indexOf(":");
      if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
  }
  expect(found, `${selector} is in the stylesheet`).toBe(true);
  return out;
}
function hex(value: string): Rgb {
  const full = value.trim().toLowerCase().match(/^#([0-9a-f]{6})$/)?.[1];
  if (!full) throw new Error(`not a #rrggbb colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}
/** An rgba() tint drawn over an opaque colour. */
function over(value: string, under: Rgb): Rgb {
  const m = value.match(/^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/);
  if (!m) throw new Error(`not an rgba() colour: ${value}`);
  const a = Number(m[4]);
  return [0, 1, 2].map((i) => Number(m[i + 1]) * a + under[i] * (1 - a)) as Rgb;
}
/** color-mix(in srgb, a share%, b). */
const mix = (a: Rgb, share: number, b: Rgb): Rgb => [0, 1, 2].map((i) => a[i] * share + b[i] * (1 - share)) as Rgb;
function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SELECTOR = ':is(.page, .themeScope)[data-theme="paper-mono"]';
const tokens = rule(pageCss, SELECTOR);
const t = (name: string) => hex(tokens[name]);
const panel = t("--chat-panel"),
  page = t("--chat-bg"),
  raised = t("--chat-panel-raised"),
  selected = t("--chat-term-select"),
  tint = over(tokens["--chat-palm-soft"], panel);
/** Every paper text sits on: the panel, the page around it, raised rows, the selected block, a hover tint. */
const papers: Record<string, Rgb> = { panel, page, raised, selected, tint };

const BODY = 7,
  OTHER = 4.5;
const body: Record<string, number> = {},
  other: Record<string, number> = {};

for (const [where, paper] of Object.entries(papers)) {
  body[`text on ${where}`] = contrast(t("--chat-text"), paper);
  other[`labels on ${where}`] = contrast(t("--chat-muted"), paper);
  other[`blue links and focus on ${where}`] = contrast(t("--chat-palm"), paper);
  other[`Gainers green on ${where}`] = contrast(t("--chat-success"), paper);
  other[`Gainers red and errors on ${where}`] = contrast(t("--chat-error"), paper);
  other[`draft tag on ${where}`] = contrast(t("--chat-draft"), paper);
}
// Filled things: Send, unread counts, the main buttons.
other["white on the blue fill"] = contrast(t("--chat-on-fill"), t("--chat-palm-fill"));
// Mentions: blue on its own light blue tint, also inside a selected or hovered row.
const mention = rule(pageCss, `${SELECTOR} .mention`);
for (const [where, paper] of Object.entries(papers))
  other[`mention on its tint (${where})`] = contrast(t("--chat-palm"), over(mention.background, paper));
// Gainers Table country blocks (#451): CN/HK red with white letters; any other country (US) grey.
const red = rule(tableCss, ".countryRed");
other["CN/HK block"] = contrast(hex(red.color === "#fff" ? "#ffffff" : red.color), hex(red.background));
other["US block"] = contrast(t("--chat-muted"), mix(t("--chat-muted"), 0.22, panel));
// #458's amber overseas marker, in a deeper amber as on Paper Terminal.
const nexus = rule(tableCss, '[data-theme="paper-mono"] .nexusButton');
other["overseas marker"] = contrast(hex(nexus.color), hex(nexus.background));
other["overseas marker on a hovered row's panel"] = contrast(hex(nexus.color), selected);
// DM bubbles: received a raised block; yours tinted 9% with the sent colour (DirectInbox.module.css).
const received = t("--chat-dm-received-bg"),
  sent = mix(t("--chat-dm-sent-bg"), 0.09, received);
for (const [where, bubble] of Object.entries({ received, sent })) {
  body[`DM text (${where})`] = contrast(t("--chat-dm-received-text"), bubble);
  other[`DM labels (${where})`] = contrast(t("--chat-dm-received-muted"), bubble);
  other[`DM links (${where})`] = contrast(t("--chat-dm-received-link"), bubble);
  other[`DM red (${where})`] = contrast(t("--chat-error"), bubble);
}

if (process.env.CHAT_PALETTE_REPORT)
  console.log(
    Object.entries({ ...body, ...other })
      .map(([name, ratio]) => `${name.padEnd(44)}${ratio.toFixed(2)}`)
      .join("\n"),
  );

describe("Paper Mono", () => {
  it("is listed as a theme, and offered by the Helper", () => {
    expect(CHAT_THEME_VALUES).toContain("paper-mono");
    expect(CHAT_HELPER_THEMES).toContainEqual({ id: "paper-mono", label: "Paper Mono", tone: "light", kind: "theme" });
  });

  it("does not take the name of the Paper colour combination", () => {
    expect(CHAT_PALETTES.map((palette) => palette.id as string)).not.toContain("paper-mono");
    expect(CHAT_HELPER_THEMES.filter((look) => look.label === "Paper Mono")).toHaveLength(1);
  });

  it("is warm off-white paper with near-black ink", () => {
    expect(luminance(panel)).toBeGreaterThan(0.85);
    expect(luminance(page)).toBeLessThan(luminance(panel));
    expect(luminance(t("--chat-text"))).toBeLessThan(0.02);
    // Warm: more red than blue in the paper.
    expect(panel[0]).toBeGreaterThan(panel[2]);
  });

  it.each(Object.keys(body))("%s is at least 7:1", (name) => {
    expect(body[name], `${name} ${body[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(BODY);
  });

  it.each(Object.keys(other))("%s is at least 4.5:1", (name) => {
    expect(other[name], `${name} ${other[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(OTHER);
  });

  it("has one accent, a blue, kept apart from the Gainers red and green", () => {
    expect(tokens["--chat-palm-fill"]).toBe(tokens["--chat-palm"]);
    expect(tokens["--chat-accent"]).toBe(tokens["--chat-palm"]);
    expect(t("--chat-palm")[2]).toBeGreaterThan(t("--chat-palm")[0] + 80);
    expect(t("--chat-error")[0]).toBeGreaterThan(t("--chat-error")[2] + 100);
    expect(t("--chat-success")[1]).toBeGreaterThan(t("--chat-success")[0] + 60);
  });

  it("draws everything in Paper Mono, with monospace fallbacks", () => {
    // The theme's own font rule comes after the monospace themes' shared one, so it wins.
    const own = [...pageCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === SELECTOR).at(-1)![2];
    const stack = own.match(/--chat-font-ui:\s*([^;]+);/)?.[1] ?? "";
    expect(stack.startsWith('"Paper Mono", ui-monospace')).toBe(true);
    expect(stack.endsWith("monospace")).toBe(true);
    expect(pageCss.lastIndexOf('--chat-font-ui: "Paper Mono"')).toBeGreaterThan(pageCss.lastIndexOf('--chat-font-ui: "JetBrainsMono Nerd Font"'));
  });

  it("serves the font from this repo as a static file, declared only at runtime", () => {
    expect(CHAT_PAPER_FONT_URL).toBe("/fonts/paper-mono/PaperMono-var.woff2");
    expect(statSync(path.join(root, "public", CHAT_PAPER_FONT_URL)).size).toBeGreaterThan(30_000);
    expect(CHAT_PAPER_FONT_CSS).toContain('font-family:"Paper Mono"');
    expect(CHAT_PAPER_FONT_CSS).toContain(`src:url("${CHAT_PAPER_FONT_URL}") format("woff2")`);
    expect(CHAT_PAPER_FONT_CSS).toContain("font-weight:100 800");
    expect(CHAT_PAPER_FONT_CSS).toContain("font-display:swap");
    // The SIL Open Font License travels with the file.
    expect(readFileSync(path.join(root, "public/fonts/paper-mono/OFL.txt"), "utf8")).toContain("SIL Open Font License");
    // No stylesheet or module import names the file: chat's CSS, its bundles and the tests that
    // bundle chat components never see a .woff2.
    expect(existsSync(path.join(root, "components/chat/chatPaperFont.css"))).toBe(false);
    expect(existsSync(path.join(root, "lib/fonts/paper-mono"))).toBe(false);
    expect(pageCss).not.toContain("woff2");
    const hook = readFileSync(path.join(root, "components/chat/room/useChatTheme.ts"), "utf8");
    expect(hook).not.toContain("chatPaperFont.css");
    expect(hook).toContain("if (paperMono) ensureChatPaperFont();");
  });

  it("adds the font rule to the page once, and nothing on the server", () => {
    const added: Array<{ attrs: Record<string, string>; textContent: string }> = [];
    const doc = {
      createElement: () => {
        const el = { attrs: {} as Record<string, string>, textContent: "", setAttribute(name: string, value: string) { this.attrs[name] = value; } };
        return el as unknown as HTMLElement;
      },
      querySelector: (selector: string) => (selector === "style[data-chat-paper-font]" && added.length ? (added[0] as unknown as Element) : null),
      head: { appendChild: <T extends Node>(node: T) => { added.push(node as unknown as (typeof added)[number]); return node; } },
    };
    ensureChatPaperFont(doc as unknown as Document);
    ensureChatPaperFont(doc as unknown as Document);
    expect(added).toHaveLength(1);
    expect(added[0].attrs).toEqual({ "data-chat-paper-font": "" });
    expect(added[0].textContent).toBe(CHAT_PAPER_FONT_CSS);
    // No document (the server): nothing to do, no error.
    expect(() => ensureChatPaperFont(undefined)).not.toThrow();
  });

  it("the account may save it once its migration has run", () => {
    // Every theme there was when Paper Mono was added; Clean, Juniper and Linden came later, with
    // migrations of their own (chatClean.test.ts, chatJuniperLinden.test.ts).
    const sql = readFileSync(path.join(root, "supabase/migrations/20270127120000_chat_paper_mono_theme.sql"), "utf8");
    for (const theme of CHAT_THEME_VALUES.filter((theme) => !["clean", "juniper", "linden", "rowan", "alder"].includes(theme))) expect(sql).toContain(`'${theme}'`);
    expect(CHAT_THEME_VALUES.indexOf("clean")).toBeGreaterThan(CHAT_THEME_VALUES.indexOf("paper-mono"));
  });
});
