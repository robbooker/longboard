// Juniper and Linden: every colour either look draws text in must reach 4.5:1 (WCAG AA) on every
// surface it sits on. This reads the colours that ship (the CSS files themselves, not a copy), like
// chatClean.test.ts, and measures each pairing the WCAG way. It also holds each look's main tokens,
// its font and its shapes in place, and checks that neither changes any other theme.
// Run with CHAT_PALETTE_REPORT=1 to print every number.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_PALETTES, CHAT_THEME_VALUES, gainersThemeOf, isLightChatTheme } from "@/lib/chatTheme";
import { chatAvatarColor } from "@/lib/chatAvatar";
import { CHAT_HELPER_THEMES } from "@/lib/chatHelperActions";
import { CHAT_JUNIPER_FONT_CSS, CHAT_JUNIPER_FONT_URL, ensureChatJuniperFont } from "@/lib/chatJuniperFont";
import { CHAT_LINDEN_FONT_CSS, CHAT_LINDEN_FONT_URL, ensureChatLindenFont } from "@/lib/chatLindenFont";

const root = path.resolve(__dirname, "../..");
const raw = (file: string) => readFileSync(path.join(root, file), "utf8");
const read = (file: string) => raw(file).replace(/\/\*[\s\S]*?\*\//g, "");
const FILES = {
  page: "components/chat/PublicChat.module.css",
  table: "components/chat/ChatGainersTable.module.css",
  quad: "components/chat/QuadChat.module.css",
  six: "components/chat/SixChat.module.css",
  composer: "components/chat/ChatComposer.module.css",
  bell: "components/chat/ChatActivityBell.module.css",
  reactions: "components/chat/MessageReactions.module.css",
  latest: "components/chat/SkipLatestButton.module.css",
  unreadDms: "components/chat/UnreadDmsButton.module.css",
  unreadStart: "components/chat/UnreadStart.module.css",
  desk: "components/chat/tradingDesk/TradingDesk.module.css",
  dms: "components/chat/DirectInbox.module.css",
} as const;
type FileKey = keyof typeof FILES;
const css = Object.fromEntries(Object.entries(FILES).map(([key, file]) => [key, read(file)])) as Record<FileKey, string>;

type Rgb = [number, number, number];
/** The declarations of every `selector { ... }` in a stylesheet (the last one wins, as in CSS). */
function rule(sheet: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  let found = false;
  for (const match of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = match[1].split(/,(?![^()]*\))/).map((part) => part.trim().replace(/\s+/g, " "));
    if (!selectors.includes(selector)) continue;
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
const squeeze = (value: string) => value.replace(/\s+/g, "").replace(/0\./g, ".");
/** The share a rule mixes the accent fill into the panel with: color-mix(in srgb, var(--chat-palm-fill) N%, var(--chat-panel)). */
function fillShare(value: string): number {
  const m = value.match(/^color-mix\(in srgb,\s*var\(--chat-palm-fill\) (\d+)%,\s*var\(--chat-panel\)\)$/);
  if (!m) throw new Error(`not a mix of the accent fill into the panel: ${value}`);
  return Number(m[1]) / 100;
}

const WHITE: Rgb = [255, 255, 255];
const AMBER = hex("#d98a00");
const OTHER = 4.5;

/** Everything measured for one look. */
function measure(id: "juniper" | "linden" | "rowan" | "alder") {
  const SELECTOR = `:is(.page, .themeScope)[data-theme="${id}"]`;
  const tokens = rule(css.page, SELECTOR);
  const t = (name: string) => hex(tokens[name]);
  const panel = t("--chat-panel"),
    page = t("--chat-bg"),
    raised = t("--chat-panel-raised"),
    header = over(tokens["--chat-header"], panel);
  const sideRule = rule(css.page, `${SELECTOR} .shell:not([data-phone="true"]${id === "rowan" || id === "alder" ? ', [data-phone-start="list"]' : ""}) > .roomTabs`);
  // The side bar is painted in one of the look's own tokens (the panel in Juniper, the page in Linden).
  const sideToken = sideRule.background.match(/^var\((--chat-[a-z-]+)\)$/)?.[1];
  if (!sideToken) throw new Error(`the side bar is not a token: ${sideRule.background}`);
  const side = t(sideToken);
  const soft = (under: Rgb) => over(tokens["--chat-palm-soft"], under);
  const tint = (selector: string, sheet: string = css.page, property = "background") => mix(t("--chat-palm-fill"), fillShare(rule(sheet, selector)[property]), panel);
  /** Every surface text sits on: panels, the page, the side bar, top bars, and each with the hover or selection grey over it. */
  const surfaces: Record<string, Rgb> = {
    "the panel": panel,
    "the page": page,
    "a raised block": raised,
    "the side bar": side,
    "a top bar": header,
    "your own message (the soft grey on the panel)": soft(panel),
    "a hovered raised block": soft(raised),
    "the soft grey over the side bar": soft(side),
  };
  const pairs: Record<string, number> = {};
  if (id === "alder") {
    surfaces["selected room, reaction, pane, table row and live line"] = t("--alder-tint");
    surfaces["hovered selection"] = soft(t("--alder-tint"));
    pairs["search, help and hovered view on the blue bar"] = contrast(t("--chat-on-fill"), t("--alder-search"));
    pairs["mark and selected view on white"] = contrast(t("--chat-palm-fill"), panel);
    pairs["bell number on yellow"] = contrast(t("--chat-text"), t("--alder-badge"));
    pairs["positive change on pale green"] = contrast(t("--chat-success"), t("--alder-gain"));
    pairs["video icon on the studio screen"] = contrast(panel, t("--chat-text"));
    // Single-character keys cover all eight buckets in the initials palette.
    const tiles = new Set(Array.from("abcdefgh", chatAvatarColor));
    expect(tiles.size).toBe(8);
    for (const tile of tiles) {
      const [h, saturation, lightness] = tile.match(/[0-9.]+/g)!.map(Number);
      const l = lightness / 100, a = saturation / 100 * Math.min(l, 1 - l);
      const rgb = [0, 8, 4].map(n => {
        const k = (n + h / 30) % 12;
        return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
      }) as Rgb;
      pairs["white initials on " + tile] = contrast(t("--chat-on-fill"), rgb);
    }
    const important = rule(css.bell, ".badge[data-important=true]");
    pairs["important update"] = contrast(hex(important.color), hex(important.background));
  }
  for (const [where, surface] of Object.entries(surfaces)) {
    pairs[`text on ${where}`] = contrast(t("--chat-text"), surface);
    pairs[`labels on ${where}`] = contrast(t("--chat-muted"), surface);
    pairs[`faint labels on ${where}`] = contrast(t("--chat-dim"), surface);
    pairs[`accent links on ${where}`] = contrast(t("--chat-palm"), surface);
    pairs[`gains green on ${where}`] = contrast(t("--chat-success"), surface);
    pairs[`alert red on ${where}`] = contrast(t("--chat-error"), surface);
    pairs[`draft tag on ${where}`] = contrast(t("--chat-draft"), surface);
  }
  // Filled things: Send, unread counts, the main buttons and their error and done states.
  pairs["white on the accent fill"] = contrast(t("--chat-on-fill"), t("--chat-palm-fill"));
  if (id === "rowan") {
    for (const token of ["--chat-palm", "--chat-error", "--chat-success"])
      pairs["dark text on " + token] = contrast(page, t(token));
  } else {
  pairs["white on the deeper accent"] = contrast(t("--chat-on-fill"), t("--chat-palm"));
  pairs["white on the alert red"] = contrast(WHITE, t("--chat-error"));
  pairs["white on the gains green"] = contrast(t("--chat-on-fill"), t("--chat-success"));
  }
  // Mentions: the deeper accent on its own pale tint of the fill.
  pairs["mention on its tint"] = contrast(t("--chat-palm"), tint(`${SELECTOR} .mention`));
  // The Unread DMs button and the number on its corner (a phone).
  const dms = rule(css.unreadDms, `[data-theme="${id}"] .button`);
  pairs["white on the Unread DMs button"] = contrast(WHITE, hex(dms["--unread-dms-bg"]));
  pairs["the Unread DMs number on its white dot"] = contrast(hex(rule(css.unreadDms, `[data-theme="${id}"] .count`).color), WHITE);
  // DM bubbles: theirs a pale block; yours tinted 9% with the sent colour (DirectInbox.module.css).
  const received = t("--chat-dm-received-bg"),
    sent = mix(t("--chat-dm-sent-bg"), 0.09, received);
  for (const [where, bubble] of Object.entries({ received, sent })) {
    pairs[`DM text (${where})`] = contrast(t("--chat-dm-received-text"), bubble);
    pairs[`DM labels (${where})`] = contrast(t("--chat-dm-received-muted"), bubble);
    pairs[`DM links (${where})`] = contrast(t("--chat-dm-received-link"), bubble);
    pairs[`DM gains (${where})`] = contrast(t("--chat-success"), bubble);
    pairs[`DM red (${where})`] = contrast(t("--chat-error"), bubble);
  }
  for (const name of ["text", "muted", "link"]) expect(tokens[`--chat-dm-sent-${name}`]).toBe(tokens[`--chat-dm-received-${name}`]);
  // Gainers Table: the CN/HK block, the grey block for any other country, and #458's amber overseas marker.
  const red = rule(css.table, ".countryRed");
  pairs["CN/HK block"] = contrast(hex(red.color === "#fff" ? "#ffffff" : red.color), hex(red.background));
  // The grey block is paler here than in the other looks (their 22% of the label colour is too dark for these labels).
  const block = rule(css.table, `[data-theme="${id}"] .countryCode:not(.countryRed)`).background.match(/^color-mix\(in srgb, var\(--chat-muted\) (\d+)%, var\(--chat-panel\)\)$/)?.[1];
  if (!block) throw new Error("the grey country block is the label colour mixed into the panel");
  pairs["US block"] = contrast(t("--chat-muted"), mix(t("--chat-muted"), Number(block) / 100, panel));
  pairs["overseas marker"] = contrast(mix(AMBER, 0.58, t("--chat-text")), mix(AMBER, 0.13, panel));
  return { SELECTOR, tokens, t, panel, page, raised, side, soft, tint, pairs };
}

const juniper = measure("juniper");
const linden = measure("linden");
const rowan = measure("rowan");
const alder = measure("alder");

for (const [surface, color] of Object.entries({
  active: "#1b1d30", selected: "#1b1c1f", hover: "#1c1d21", control: "#24262c", mention: "#202137",
})) {
  for (const token of ["--chat-text", "--chat-muted", "--chat-dim", "--chat-palm", "--chat-error", "--chat-success"])
    rowan.pairs[token + " on " + surface] = contrast(rowan.t(token), hex(color));
  rowan.pairs["bright text on " + surface] = contrast(hex("#f7f8f8"), hex(color));
}
rowan.pairs["on air"] = contrast(rowan.t("--chat-error"), hex("#341a1d"));
rowan.pairs["phone gain"] = contrast(rowan.t("--chat-success"), hex("#14251f"));
rowan.pairs["logo gradient end"] = contrast(WHITE, hex("#4b55b8"));
alder.pairs["blue toolbar"] = contrast(WHITE, alder.t("--chat-palm-fill"));

describe("Alder", () => {
  it("uses the same measured colors in the bar, pane, picker and table", () => {
    const layout = read("components/chat/alder/Alder.module.css");
    expect(alder.tokens).toMatchObject({
      "--chat-bg": "#f5f5f5",
      "--chat-panel": "#ffffff",
      "--chat-palm-fill": "#1565c0",
      "--alder-tint": "#e3f2fd",
      "--chat-font-ui": '"Alder Roboto", system-ui, sans-serif',
      "--alder-mono": '"Alder Mono", ui-monospace, monospace',
    });
    expect(rule(layout, ".bar")).toMatchObject({ background: "var(--chat-palm-fill)", color: "var(--chat-on-fill)" });
    expect(rule(layout, ".bar form").background).toBe("var(--alder-search)");
    expect(rule(css.bell, '[data-theme="alder"] .bell .badge')).toMatchObject({ background: "var(--alder-badge)", color: "var(--chat-text)" });
    expect(rule(css.table, '[data-theme="alder"] .table .gain').background).toBe("var(--alder-gain)");
    expect(rule(css.quad, '.page[data-theme="alder"] .pane:is([data-current],:focus-within) .paneHeader').background).toBe("var(--alder-tint)");
    expect(rule(css.reactions, '[data-theme="alder"] .footer button[aria-pressed=true]').background).toBe("var(--alder-tint)");
    expect(rule(read("components/chat/ChatLookPicker.module.css"), '.look .swatch[data-theme="alder"]')["border-top"]).toBe("6px solid var(--chat-palm-fill)");
  });
  it("scopes shared rules to Alder", () => {
    const extra = ["multiNav/MultiNav", "ChatLookPicker", "ChatSearch", "games/games"].map(name => `components/chat/${name}.module.css`);
    for (const file of [...Object.values(FILES), ...extra, "components/reader/library.module.css"]) {
      const block = raw(file).split("/* Alder */");
      expect(block, file).toHaveLength(2);
      for (const match of block[1].split("/* Rowan */")[0].matchAll(/([^{}]+)\{[^{}]*\}/g)) {
        for (const part of match[1].split(/,(?![^()]*\))/)) expect(part, file).toContain('[data-theme="alder"]');
      }
    }
  });
});

for (const [name, look] of Object.entries({ rowan, alder })) {
  describe(name, () => {
    it.each(Object.entries(look.pairs))("%s reaches 4.5:1", (_, ratio) => {
      expect(ratio).toBeGreaterThanOrEqual(OTHER);
    });
    it("is offered in Profile and by the Helper", () => {
      const label = name === "rowan" ? "Rowan" : "Alder";
      expect(CHAT_HELPER_THEMES).toContainEqual({ id: name, label, tone: name === "rowan" ? "dark" : "light", kind: "theme" });
      expect(raw("components/chat/room/useChatTheme.ts")).toContain(`{ value: "${name}", label: "${label}", icon: "${name === "rowan" ? "moon" : "sun"}" }`);
    });
  });
}

// Juniper's own pairings: what is selected is the ink colour (an outline, or a filled pill with the panel's colour on it).
{
  const { t, raised, soft, pairs, tokens, panel } = juniper;
  pairs["the room you are in (text on the raised grey)"] = contrast(t("--chat-text"), raised);
  pairs["the view you are in (panel colour on the ink pill)"] = contrast(panel, t("--chat-text"));
  // Send, search and the logo run from the fill to a deeper pink; white must read at both ends.
  const end = rule(css.composer, '[data-theme="juniper"] .send').background.match(/^linear-gradient\(135deg, var\(--chat-palm-fill\), (#[0-9a-f]{6})\)$/)?.[1];
  if (!end) throw new Error("Juniper's Send is the fill running to one deeper colour");
  pairs["white at the far end of Send"] = contrast(t("--chat-on-fill"), hex(end));
  expect(rule(css.page, `${juniper.SELECTOR} .primaryButton`).background).toBe("var(--chat-palm-fill)");
  const layout = read("components/chat/juniper/Juniper.module.css");
  for (const target of [".logo i", ".bar form button"]) {
    expect(rule(layout, `[data-theme="juniper"] ${target}`).background).toBe(`linear-gradient(135deg, var(--chat-palm-fill), ${end})`);
  }
  pairs["the first-unread pill"] = contrast(t("--chat-on-fill"), t("--chat-palm-fill"));
  pairs["labels in the day pill"] = contrast(t("--chat-muted"), raised);
  pairs["labels in a hovered row of the open table row"] = contrast(t("--chat-muted"), soft(raised));
  expect(tokens["--chat-palm-soft"]).toMatch(/^rgba\(/);
}
// Linden's own pairings: what is selected is tinted with the indigo, in the deeper indigo's words.
{
  const { t, tint, pairs } = linden;
  const openRow = tint('[data-theme="linden"] .table tbody tr[data-open]', css.table);
  pairs["the open table row's symbol on its tint"] = contrast(t("--chat-palm"), openRow);
  pairs["text on the open table row"] = contrast(t("--chat-text"), openRow);
  pairs["labels on the open table row"] = contrast(t("--chat-muted"), openRow);
  pairs["gains green on the open table row"] = contrast(t("--chat-success"), openRow);
  pairs["alert red on the open table row"] = contrast(t("--chat-error"), openRow);
  pairs["the room you are in (deeper indigo on white)"] = contrast(t("--chat-palm"), linden.panel);
  pairs["your reaction on its tint"] = contrast(t("--chat-palm"), tint('[data-theme="linden"] .footer button[aria-pressed=true]', css.reactions));
  pairs["the pane being typed in: its name on the tinted header"] = contrast(t("--chat-palm"), tint('.page[data-theme="linden"] .pane:focus-within .paneHeader', css.quad));
  pairs["the first-unread tag on its tint"] = contrast(t("--chat-palm"), tint('[data-theme="linden"] .marker', css.unreadStart));
  pairs["the sorted heading on the panel"] = contrast(t("--chat-palm"), linden.panel);
}

if (process.env.CHAT_PALETTE_REPORT)
  for (const [name, look] of Object.entries({ juniper, linden, rowan, alder }))
    console.log(
      `${name}\n` +
        Object.entries(look.pairs)
          .map(([pair, ratio]) => `  ${pair.padEnd(72)}${ratio.toFixed(2)}`)
          .join("\n"),
    );

describe("Juniper and Linden", () => {
  it("are listed as themes, last, and offered by the Helper", () => {
    expect(CHAT_THEME_VALUES.slice(-4)).toEqual(["juniper", "linden", "rowan", "alder"]);
    expect(CHAT_THEME_VALUES).toHaveLength(11);
    expect(CHAT_HELPER_THEMES).toContainEqual({ id: "juniper", label: "Juniper", tone: "light", kind: "theme" });
    expect(CHAT_HELPER_THEMES).toContainEqual({ id: "linden", label: "Linden", tone: "light", kind: "theme" });
    for (const id of ["juniper", "linden"]) expect(CHAT_PALETTES.map((palette) => palette.id as string)).not.toContain(id);
    const hook = raw("components/chat/room/useChatTheme.ts");
    expect(hook).toContain('{ value: "juniper", label: "Juniper", icon: "sun" }');
    expect(hook).toContain('{ value: "linden", label: "Linden", icon: "sun" }');
  });

  it.each([
    ["juniper", juniper],
    ["linden", linden],
  ] as const)("%s is a light theme: the Gainers Table and the gainers pages use their light look", (id, look) => {
    expect(isLightChatTheme(id)).toBe(true);
    expect(gainersThemeOf(id)).toBe("light");
    expect(raw("components/gainers/GainersPage.tsx")).toContain(`s==="${id}"`);
    expect(raw("components/gainers/GainersPage.tsx")).toMatch(/s==="juniper"\|\|s==="linden"\|\|s==="clean"\?"light"/);
    expect(luminance(look.panel)).toBeGreaterThan(0.95);
    expect(luminance(look.page)).toBeGreaterThan(0.9);
    expect(luminance(look.t("--chat-text"))).toBeLessThan(0.03);
    // It adds no colour token of its own: the stage's dark panel over the video sets the chat's
    // tokens again (chatStageTheme.test.ts), and one it did not know would stay light there.
    expect(Object.keys(look.tokens).filter((name) => name.startsWith(`--chat-${id}`))).toEqual([]);
  });

  it("Juniper keeps its colours: a white page, near-black ink, one crimson accent", () => {
    expect(juniper.tokens).toMatchObject({
      "--chat-bg": "#ffffff",
      "--chat-panel": "#ffffff",
      "--chat-panel-raised": "#f7f7f7",
      "--chat-text": "#222222",
      "--chat-muted": "#6a6a6a",
      "--chat-line": "#dddddd",
      "--chat-palm-fill": "#dc1650",
      "--chat-palm": "#b30f42",
      "--chat-on-fill": "#ffffff",
      "--chat-error": "#a8123a",
      "--chat-success": "#00660a",
    });
    expect(juniper.tokens["--chat-accent"]).toBe(juniper.tokens["--chat-palm-fill"]);
    // The thinner line: the line mixed 59% into the panel, #ebebeb give or take one step.
    const thin = rule(css.page, `${juniper.SELECTOR} .header`)["border-bottom-color"];
    expect(thin).toBe("color-mix(in srgb, var(--chat-line) 59%, var(--chat-panel))");
    mix(juniper.t("--chat-line"), 0.59, juniper.panel).forEach((part, i) => expect(Math.abs(part - hex("#ebebeb")[i])).toBeLessThanOrEqual(1.5));
    // The deeper red is a darker crimson than the fill. Both have more blue than green.
    const [fill, deep, alert] = [juniper.t("--chat-palm-fill"), juniper.t("--chat-palm"), juniper.t("--chat-error")];
    expect(luminance(deep)).toBeLessThan(luminance(fill));
    expect(fill[2]).toBeGreaterThan(fill[1] + 10);
    expect(deep[2]).toBeGreaterThan(deep[1] + 10);
    expect(alert[2]).toBeGreaterThan(alert[1] + 20);
    expect(juniper.t("--chat-success")[1]).toBeGreaterThan(juniper.t("--chat-success")[0] + 60);
  });

  it("Linden keeps its colours: a cool grey page, white cards, one indigo", () => {
    expect(linden.tokens).toMatchObject({
      "--chat-bg": "#f4f7fb",
      "--chat-panel": "#ffffff",
      "--chat-panel-raised": "#f4f7fb",
      "--chat-text": "#1c2340",
      "--chat-muted": "#596579",
      "--chat-line": "#e3e8ee",
      "--chat-palm-fill": "#4b5fe6",
      "--chat-palm": "#3a49d4",
      "--chat-on-fill": "#ffffff",
      "--chat-error": "#c0123c",
      "--chat-success": "#05690d",
    });
    expect(linden.tokens["--chat-accent"]).toBe(linden.tokens["--chat-palm-fill"]);
    // Cool: more blue than red in the page.
    expect(linden.page[2]).toBeGreaterThan(linden.page[0]);
    expect(luminance(linden.page)).toBeLessThan(luminance(linden.panel));
    const thin = rule(css.page, `${linden.SELECTOR} .header`)["border-bottom-color"];
    expect(thin).toBe("color-mix(in srgb, var(--chat-line) 64%, var(--chat-panel))");
    mix(linden.t("--chat-line"), 0.64, linden.panel).forEach((part, i) => expect(Math.abs(part - hex("#edf0f4")[i])).toBeLessThanOrEqual(1.5));
    const [fill, deep, alert] = [linden.t("--chat-palm-fill"), linden.t("--chat-palm"), linden.t("--chat-error")];
    expect(fill[2]).toBeGreaterThan(fill[0] + 100);
    expect(deep[2]).toBeGreaterThan(deep[0] + 100);
    expect(alert[0]).toBeGreaterThan(alert[2] + 100);
    expect(linden.t("--chat-success")[1]).toBeGreaterThan(linden.t("--chat-success")[0] + 60);
  });

  it.each(Object.keys(juniper.pairs))("Juniper: %s is at least 4.5:1", (name) => {
    expect(juniper.pairs[name], `${name} ${juniper.pairs[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(OTHER);
  });

  it.each(Object.keys(linden.pairs))("Linden: %s is at least 4.5:1", (name) => {
    expect(linden.pairs[name], `${name} ${linden.pairs[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(OTHER);
  });

  it("Juniper is set in Figtree, asked for only once the theme is on screen", () => {
    const base = rule(css.page, ".themeScope")["--chat-font-ui"];
    expect(base).toBe('system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif');
    // Until the file is here, and for a letter it lacks, the app's own sans.
    expect(juniper.tokens["--chat-font-ui"]).toBe(`"Juniper Figtree", ${base}`);
    expect(juniper.tokens["font-family"]).toBe("var(--chat-font-ui)");
    for (const sheet of Object.values(css)) expect(sheet).not.toMatch(/@font-face|woff/);
    expect(CHAT_JUNIPER_FONT_URL).toBe("/fonts/figtree/Figtree-var-latin.woff2");
    expect(CHAT_JUNIPER_FONT_CSS).toContain('font-family:"Juniper Figtree"');
    expect(CHAT_JUNIPER_FONT_CSS).toContain("font-weight:300 900");
    expect(CHAT_JUNIPER_FONT_CSS).toContain("font-display:swap");
    const served = readFileSync(path.join(root, "public", CHAT_JUNIPER_FONT_URL));
    expect(served.subarray(0, 4).toString("latin1")).toBe("wOF2");
    expect(served.length).toBeLessThan(40_000);
    expect(raw("public/fonts/figtree/OFL.txt")).toContain("SIL Open Font License");
    const hook = raw("components/chat/room/useChatTheme.ts");
    expect(hook.match(/ensureChatJuniperFont\(\)/g)).toHaveLength(1);
    expect(hook).toContain("if (juniper) ensureChatJuniperFont();");
    for (const file of ["app/layout.tsx", "app/chat/page.tsx", "app/globals.css"]) if (existsSync(path.join(root, file))) expect(raw(file)).not.toMatch(/chatJuniperFont|fonts\/figtree\//);
  });

  it("Linden is set in Inter, asked for only once the theme is on screen", () => {
    expect(linden.tokens["--chat-font-ui"]).toBe('"Linden Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif');
    expect(linden.tokens["font-variant-numeric"]).toBe("tabular-nums");
    // The file the TV pages already ship, served as a static file with its licence beside it.
    expect(CHAT_LINDEN_FONT_URL).toBe("/fonts/inter/Inter-var-latin.woff2");
    expect(CHAT_LINDEN_FONT_CSS).toContain('font-family:"Linden Inter"');
    // A name of its own: Clean lists plain Inter as a fallback, and must not pick this file up.
    expect(CHAT_LINDEN_FONT_CSS).not.toContain('font-family:"Inter"');
    expect(CHAT_LINDEN_FONT_CSS).toContain("font-weight:400 600");
    expect(CHAT_LINDEN_FONT_CSS).toContain("font-display:swap");
    const served = readFileSync(path.join(root, "public", CHAT_LINDEN_FONT_URL));
    expect(served.equals(readFileSync(path.join(root, "lib/fonts/inter/Inter-var-latin.woff2")))).toBe(true);
    expect(raw("public/fonts/inter/OFL.txt")).toContain("SIL Open Font License");
    // Only the theme hook asks for it, and only for Linden; no stylesheet and no layout names the file.
    const hook = raw("components/chat/room/useChatTheme.ts");
    expect(hook.match(/ensureChatLindenFont\(\)/g)).toHaveLength(1);
    expect(hook).toContain("if (linden) ensureChatLindenFont();");
    expect(hook.match(/ensureChatPaperFont\(\)/g)).toHaveLength(1);
    for (const file of ["app/layout.tsx", "app/chat/page.tsx", "app/globals.css"]) if (existsSync(path.join(root, file))) expect(raw(file)).not.toMatch(/chatLindenFont|fonts\/inter\//);
  });

  it.each([
    ["Linden", "data-chat-linden-font", CHAT_LINDEN_FONT_CSS, ensureChatLindenFont],
    ["Juniper", "data-chat-juniper-font", CHAT_JUNIPER_FONT_CSS, ensureChatJuniperFont],
  ] as const)("adds %s's font rule to the page once, and never on the server", (_, attribute, fontCss, ensureFont) => {
    const added: Array<{ attrs: Record<string, string>; textContent: string }> = [];
    const doc = {
      createElement: () => {
        const el = { attrs: {} as Record<string, string>, textContent: "", setAttribute: (name: string, value: string) => void (el.attrs[name] = value) };
        return el;
      },
      querySelector: (selector: string) => (selector === `style[${attribute}]` && added.length ? (added[0] as unknown as Element) : null),
      head: { appendChild: (el: unknown) => (added.push(el as (typeof added)[number]), el) },
    };
    ensureFont(doc as unknown as Document);
    ensureFont(doc as unknown as Document);
    expect(added).toHaveLength(1);
    expect(added[0].attrs).toEqual({ [attribute]: "" });
    expect(added[0].textContent).toBe(fontCss);
    expect(() => ensureFont(undefined)).not.toThrow();
  });

  it("Juniper has soft, rounded shapes: a 20px panel, pill controls, the room you are in outlined in ink", () => {
    const S = juniper.SELECTOR;
    expect(rule(css.page, `${S} .shell`)["border-radius"]).toBe("20px");
    expect(rule(css.page, `${S} .shell`)["box-shadow"]).toBe("0 6px 16px rgba(0, 0, 0, 0.06)");
    expect(rule(css.page, `${S} .menuTrigger`)["border-radius"]).toBe("999px");
    expect(rule(css.page, `${S} .primaryButton`)["border-radius"]).toBe("12px");
    expect(rule(css.page, `${S} .message > .avatar`)["border-radius"]).toBe("50%");
    expect(rule(css.page, `${S} dialog`)["border-radius"]).toBe("20px");
    const here = rule(css.page, `${S} .shell:not([data-phone="true"], [data-phone-start="list"]) > .roomTabs > a[aria-current="page"]`);
    expect(here.background).toBe("var(--chat-panel-raised)");
    expect(here.color).toBe("var(--chat-text)");
    expect(here["box-shadow"]).toBe("inset 0 0 0 2px var(--chat-text)");
    expect(rule(css.page, `${S} .roomTabs > a`)["border-radius"]).toBe("999px");
    // The view you are in (Six's switch) and the bell's filter: a pill filled with the ink colour.
    const view = rule(css.six, '[data-theme="juniper"] .viewSwitch a[aria-current="page"]');
    expect([view.background, view.color]).toEqual(["var(--chat-text)", "var(--chat-panel)"]);
    expect(rule(css.composer, '[data-theme="juniper"] .field')["border-radius"]).toBe("24px");
    expect(rule(css.table, '[data-theme="juniper"] .frame')["border-radius"]).toBe("20px");
    expect(rule(css.quad, '.page[data-theme="juniper"] .pane')["border-radius"]).toBe("20px");
  });

  it("Linden has precise shapes: 8px cards drawn by layered shadows, 6px controls, small capital headings", () => {
    const S = linden.SELECTOR;
    const CARD = "0 0 0 1px rgba(52, 62, 92, 0.09), 0 2px 5px rgba(52, 62, 92, 0.08), 0 1px 1px rgba(0, 0, 0, 0.05)";
    const shell = rule(css.page, `${S} .shell`);
    expect(shell["border-radius"]).toBe("8px");
    expect(shell["box-shadow"]).toBe(CARD);
    expect(shell["border-color"]).toBe("transparent");
    expect(rule(css.page, `${S} .menuTrigger`)["border-radius"]).toBe("6px");
    expect(rule(css.page, `${S} .primaryButton`)["border-radius"]).toBe("6px");
    expect(rule(css.page, `${S} dialog`)["border-radius"]).toBe("8px");
    const here = rule(css.page, `${S} .shell:not([data-phone="true"], [data-phone-start="list"]) > .roomTabs > a[aria-current="page"]`);
    expect(here.background).toBe("var(--chat-panel)");
    expect(here.color).toBe("var(--chat-palm)");
    expect(here["box-shadow"]).toBe(CARD);
    const heading = rule(css.page, `${S} .shell:not([data-phone="true"], [data-phone-start="list"]) > .roomTabs > .navHeading`);
    expect(heading["text-transform"]).toBe("uppercase");
    expect(squeeze(rule(css.table, '[data-theme="linden"] .frame')["box-shadow"])).toBe(squeeze(CARD));
    expect(squeeze(rule(css.quad, '.page[data-theme="linden"] .pane')["box-shadow"])).toBe(squeeze(CARD));
    expect(rule(css.quad, '.page[data-theme="linden"] .pane')["border-radius"]).toBe("8px");
    expect(rule(css.composer, '[data-theme="linden"] .field')["border-radius"]).toBe("8px");
  });

  it("the Gainers Table: Linden's headings are small capitals and its open row carries an indigo bar; Juniper's a black one", () => {
    const head = rule(css.table, '[data-theme="linden"] .table thead th');
    expect(head["text-transform"]).toBe("uppercase");
    expect(head["letter-spacing"]).toBe("0.05em");
    // 11px, times the member's Text size (1 at Default).
    expect(head["font-size"]).toBe("calc(11px * var(--chat-text-scale, 1))");
    expect(rule(css.table, '[data-theme="linden"] .table thead th[data-sorted]').color).toBe("var(--chat-palm)");
    const indigo = rule(css.table, '[data-theme="linden"] .table tbody tr[data-open] .symbol');
    expect(indigo["box-shadow"]).toBe("inset 3px 0 0 var(--chat-palm-fill)");
    expect(indigo.color).toBe("var(--chat-palm)");
    const black = rule(css.table, '[data-theme="juniper"] .table tbody tr[data-open] .symbol');
    expect(black["box-shadow"]).toBe("inset 3px 0 0 var(--chat-text)");
    expect(rule(css.table, '[data-theme="juniper"] .table tbody tr[data-open]').background).toBe("var(--chat-panel-raised)");
    // Juniper keeps the plain headings; both tables keep their numbers in even columns (the table's own rule).
    expect(css.table).not.toMatch(/\[data-theme="juniper"\] \.table thead th \{[^}]*text-transform/);
    expect(rule(css.table, ".table")["font-variant-numeric"]).toBe("tabular-nums");
  });

  it("shows which pane or message box is being typed in", () => {
    // Juniper: the box takes the ink edge; the pane the crimson edge, a 2px ring and a soft red shadow.
    const inner = rule(css.composer, '[data-theme="juniper"] .field:has(.input:focus-visible)');
    expect(inner["box-shadow"]).toBe("none");
    expect(inner["border-color"]).toBe("transparent");
    expect(inner.outline).toBe("0");
    const jBox = rule(css.composer, '[data-theme="juniper"] .bar:has(.input:focus-visible)');
    expect(jBox["border-color"]).toBe("var(--chat-text)");
    expect(jBox["box-shadow"]).toBe("0 0 0 1px var(--chat-text), 0 4px 14px rgba(0, 0, 0, 0.1)");
    expect(jBox.outline).toBe("0");
    const jPane = rule(css.quad, '.page[data-theme="juniper"] .pane:focus-within');
    expect(jPane["border-color"]).toBe("var(--chat-palm-fill)");
    expect(jPane["box-shadow"]).toBe("0 0 0 2px var(--chat-palm-fill),0 10px 28px rgba(220,22,80,.18)");
    // Linden: the box takes the indigo edge and a 4px ring; the pane a 2px indigo ring with a halo.
    const lBox = rule(css.composer, '[data-theme="linden"] .field:has(.input:focus-visible)');
    expect(lBox["border-color"]).toBe("var(--chat-palm-fill)");
    expect(lBox["box-shadow"]).toBe("0 0 0 4px rgba(75, 95, 230, 0.22)");
    const lField = rule(css.page, `${linden.SELECTOR} :is(.composer, .nameInput):focus-visible`);
    expect(squeeze(lField["box-shadow"])).toBe(squeeze(lBox["box-shadow"]));
    const lPane = rule(css.quad, '.page[data-theme="linden"] .pane:focus-within');
    expect(lPane["border-color"]).toBe("var(--chat-palm-fill)");
    expect(lPane["box-shadow"]).toBe("0 0 0 2px var(--chat-palm-fill),0 0 0 6px rgba(75,95,230,.2),0 6px 16px rgba(58,73,212,.14)");
    // The rings are the looks' own fills, written out for the shadow.
    expect(hex("#dc1650")).toEqual([220, 22, 80]);
    expect(juniper.t("--chat-palm-fill")).toEqual([220, 22, 80]);
    expect(linden.t("--chat-palm-fill")).toEqual([75, 95, 230]);
    // Six draws its cards with Quad's pane, so the same rule marks a card.
    expect(raw("components/chat/SixChat.tsx")).toMatch(/className=\{[^}]*quad\.pane/);
  });

  it("covers the small spots: the Unread DMs button, reaction chips, the jump-to-latest arrow, the first-unread marker", () => {
    for (const id of ["juniper", "linden"] as const) {
      const look = id === "juniper" ? juniper : linden;
      expect(rule(css.unreadDms, `[data-theme="${id}"] .button`)["--unread-dms-bg"]).toMatch(/^#[0-9a-f]{6}$/);
      expect(rule(css.reactions, `[data-theme="${id}"] .footer button`).background).toBe("var(--chat-panel)");
      expect(rule(css.reactions, `[data-theme="${id}"] .footer button[aria-pressed=true]`)["border-color"]).toMatch(/^var\(--chat-(text|palm-fill)\)$/);
      const arrow = rule(css.latest, `[data-theme="${id}"] .button.button`);
      expect(arrow["border-color"]).not.toBe("currentColor");
      expect(arrow.background).toBe("var(--chat-panel)");
      expect(rule(css.unreadStart, `[data-theme="${id}"] .marker`)["border-color"]).toBe("transparent");
      expect(rule(css.unreadStart, `[data-theme="${id}"] :global(article):has(> .marker)`).outline).toBeDefined();
      expect(rule(css.bell, `[data-theme="${id}"] .badge:not([data-important=true])`).background).toBe("var(--chat-palm-fill)");
      expect(rule(css.page, `${look.SELECTOR} .activityBadge`).color).toBe("var(--chat-on-fill)");
    }
    // Juniper's Unread DMs button is its own fill; Linden's a brighter crimson than its alert red.
    expect(rule(css.unreadDms, '[data-theme="juniper"] .button')["--unread-dms-bg"]).toBe(juniper.tokens["--chat-palm-fill"]);
    expect(rule(css.unreadDms, '[data-theme="juniper"] .count').color).toBe(juniper.tokens["--chat-palm"]);
    expect(rule(css.unreadDms, '[data-theme="linden"] .count').color).toBe(linden.tokens["--chat-error"]);
  });

  it("uses Linden’s indigo fill and contrasting glyph for the sidebar and phone logo", () => {
    const tile = rule(css.page, '.page[data-theme="linden"] .lindenLogo i');
    expect(tile.background).toBe("var(--chat-palm-fill)");
    expect(tile.color).toBe("var(--chat-on-fill)");
  });

  it("change no other theme: every rule of theirs is scoped to Juniper or Linden", () => {
    const mine = /juniper|linden/;
    const scoped = /\[data-theme="(juniper|linden)"\]/;
    for (const [key, file] of Object.entries(FILES)) {
      const sheet = css[key as FileKey];
      const rules = [...sheet.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim()).filter((selector) => mine.test(selector));
      expect(rules.length, `${file} has rules for the two looks`).toBeGreaterThan(0);
      for (const selector of rules) for (const part of selector.split(/,(?![^()]*\))/)) expect(part, `${file}: ${part}`).toMatch(scoped);
      // And everything they added sits after the last rule of any other theme: the file's earlier text is as it was.
      const first = raw(file).search(mine);
      expect(raw(file).slice(first)).not.toMatch(/data-theme="(dark|light|blade-runner|terminal|paper-terminal|paper-mono|clean)"/);
    }
    // No shared stylesheet was touched for them.
    for (const file of ["app/globals.css", "tailwind.config.ts", "app/layout.tsx"]) expect(raw(file)).not.toMatch(mine);
  });

  it("the picker shows eleven looks in four rows of up to three", () => {
    const picker = read("components/chat/ChatLookPicker.module.css");
    expect(rule(picker, ".themes")["grid-template-columns"]).toBe("repeat(3, minmax(0, 1fr))");
    expect(Math.ceil(CHAT_THEME_VALUES.length / 3)).toBe(4);
  });

  it("the account may save them once their migration has run", () => {
    const sql = raw("supabase/migrations/20270210120000_chat_juniper_linden_themes.sql");
    for (const theme of CHAT_THEME_VALUES.slice(0, 9)) expect(sql).toContain(`'${theme}'`);
    expect(sql).toContain("chat_activity_preferences_theme_check");
    const down = raw("supabase/rollbacks/20270210120000_chat_juniper_linden_themes.down.sql");
    expect(down).toContain("set theme = 'light' where theme in ('juniper', 'linden')");
    expect(down.indexOf("update public.chat_activity_preferences")).toBeLessThan(down.indexOf("drop constraint"));
    const check = down.slice(down.indexOf("check (theme in"));
    for (const theme of CHAT_THEME_VALUES.slice(0, 7)) expect(check).toContain(`'${theme}'`);
    expect(check).not.toMatch(/juniper|linden/);
    const latest = raw("supabase/migrations/20270221120000_chat_rowan_alder_themes.sql");
    const rollback = raw("supabase/rollbacks/20270221120000_chat_rowan_alder_themes.down.sql");
    expect(latest).toContain("check (theme in (" + CHAT_THEME_VALUES.map(v => "'" + v + "'").join(",") + "))");
    expect(rollback).toContain("set theme = 'dark' where theme = 'rowan'");
    expect(rollback).toContain("set theme = 'light' where theme = 'alder'");
    expect(rollback.slice(rollback.indexOf("alter table"))).toEqual(sql.slice(sql.indexOf("alter table")));
  });
});

it("gives a face in a direct message a size in every look that shows one", () => {
  for (const theme of ["juniper", "rowan", "alder"]) {
    const face = rule(css.dms ?? read("components/chat/DirectInbox.module.css"), `[data-theme="${theme}"] .message .face`);
    expect([face.width, face.height], theme).toEqual(["var(--face)", "var(--face)"]);
  }
});
