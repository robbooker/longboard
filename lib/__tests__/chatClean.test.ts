// Clean: every colour it draws text in must reach 4.5:1 (WCAG AA) on every surface it sits on. This
// reads the colours that ship (the CSS files themselves, not a copy), like chatPaperMono.test.ts,
// and measures each pairing the WCAG way. It also holds the look's main tokens, its font (the
// device's own: nothing is downloaded) and its shapes in place.
// Run with CHAT_PALETTE_REPORT=1 to print every number.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_PALETTES, CHAT_THEME_VALUES, gainersThemeOf, isLightChatTheme } from "@/lib/chatTheme";
import { CHAT_HELPER_THEMES } from "@/lib/chatHelperActions";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const pageCss = read("components/chat/PublicChat.module.css");
const tableCss = read("components/chat/ChatGainersTable.module.css");
const quadCss = read("components/chat/QuadChat.module.css");
const sixCss = read("components/chat/SixChat.module.css");
const composerCss = read("components/chat/ChatComposer.module.css");

type Rgb = [number, number, number];
/** The declarations of every `selector { ... }` in a stylesheet (the last one wins, as in CSS). */
function rule(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  let found = false;
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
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

const SELECTOR = ':is(.page, .themeScope)[data-theme="clean"]';
const tokens = rule(pageCss, SELECTOR);
const t = (name: string) => hex(tokens[name]);
const WHITE: Rgb = [255, 255, 255];
const panel = t("--chat-panel"),
  page = t("--chat-bg"),
  raised = t("--chat-panel-raised"),
  side = hex(rule(pageCss, `${SELECTOR} .shell:not([data-phone="true"]) > .roomTabs`).background),
  header = over(tokens["--chat-header"], panel);
const soft = (under: Rgb) => over(tokens["--chat-palm-soft"], under);
/** Every surface text sits on: panels, the page, the side bar, top bars, and each with the hover or selection grey over it. */
const surfaces: Record<string, Rgb> = {
  "the panel": panel,
  "the page": page,
  "a raised block": raised,
  "the side bar": side,
  "a top bar": header,
  "your own message (the soft grey on the panel)": soft(panel),
  "a hovered raised block": soft(raised),
};
// The soft grey over the side bar (a notice box, a status chip): only plain text and labels are drawn on it.
const softOnSide = soft(side);
// A hovered side-bar row lifts to the raised colour, already in the list above.
const sideHover = rule(pageCss, `${SELECTOR} .roomTabs > a:hover`);

const OTHER = 4.5;
const pairs: Record<string, number> = {};
for (const [where, surface] of Object.entries(surfaces)) {
  pairs[`text on ${where}`] = contrast(t("--chat-text"), surface);
  pairs[`labels on ${where}`] = contrast(t("--chat-muted"), surface);
  pairs[`faint labels on ${where}`] = contrast(t("--chat-dim"), surface);
  pairs[`blue links on ${where}`] = contrast(t("--chat-palm"), surface);
  pairs[`gains green on ${where}`] = contrast(t("--chat-success"), surface);
  pairs[`alert red on ${where}`] = contrast(t("--chat-error"), surface);
  pairs[`draft tag on ${where}`] = contrast(t("--chat-draft"), surface);
}
pairs["text on the soft grey over the side bar"] = contrast(t("--chat-text"), softOnSide);
pairs["labels on the soft grey over the side bar"] = contrast(t("--chat-muted"), softOnSide);
// Filled things: Send, unread counts, the room you are in, the main buttons and their error and done states.
pairs["white on the blue fill"] = contrast(t("--chat-on-fill"), t("--chat-palm-fill"));
pairs["white on the alert red"] = contrast(WHITE, t("--chat-error"));
pairs["white on the gains green"] = contrast(t("--chat-on-fill"), t("--chat-success"));
// The unread count inside the room you are in: blue on white.
pairs["the unread count in the selected row"] = contrast(t("--chat-palm-fill"), t("--chat-on-fill"));
// Mentions: blue on its own pale blue tint, also in your own message and on a raised block.
const mention = rule(pageCss, `${SELECTOR} .mention`);
for (const where of ["the panel", "a raised block", "your own message (the soft grey on the panel)"])
  pairs[`mention on its tint (${where})`] = contrast(t("--chat-palm"), over(mention.background, surfaces[where]));
// DM bubbles: theirs a pale grey block; yours tinted 9% with the sent colour (DirectInbox.module.css).
const received = t("--chat-dm-received-bg"),
  sent = mix(t("--chat-dm-sent-bg"), 0.09, received);
for (const [where, bubble] of Object.entries({ received, sent })) {
  pairs[`DM text (${where})`] = contrast(t("--chat-dm-received-text"), bubble);
  pairs[`DM labels (${where})`] = contrast(t("--chat-dm-received-muted"), bubble);
  pairs[`DM links and gains (${where})`] = contrast(t("--chat-dm-received-link"), bubble);
  pairs[`DM red (${where})`] = contrast(t("--chat-error"), bubble);
}
// Gainers Table: the CN/HK block, the grey block for any other country, and #458's amber overseas marker.
const AMBER = hex("#d98a00");
const red = rule(tableCss, ".countryRed");
pairs["CN/HK block"] = contrast(hex(red.color === "#fff" ? "#ffffff" : red.color), hex(red.background));
pairs["US block"] = contrast(t("--chat-muted"), mix(t("--chat-muted"), 0.22, panel));
pairs["overseas marker"] = contrast(mix(AMBER, 0.58, t("--chat-text")), mix(AMBER, 0.13, panel));

if (process.env.CHAT_PALETTE_REPORT)
  console.log(
    Object.entries(pairs)
      .map(([name, ratio]) => `${name.padEnd(72)}${ratio.toFixed(2)}`)
      .join("\n"),
  );

describe("Clean", () => {
  it("is listed as a theme, after Paper Mono, and offered by the Helper", () => {
    // It was the last when it was added; Juniper and Linden came later (chatJuniperLinden.test.ts).
    expect(CHAT_THEME_VALUES.indexOf("clean")).toBe(CHAT_THEME_VALUES.indexOf("paper-mono") + 1);
    expect(CHAT_THEME_VALUES.slice(CHAT_THEME_VALUES.indexOf("clean") + 1)).toEqual(["juniper", "linden", "rowan", "alder"]);
    expect(CHAT_HELPER_THEMES).toContainEqual({ id: "clean", label: "Clean", tone: "light", kind: "theme" });
    expect(CHAT_PALETTES.map((palette) => palette.id as string)).not.toContain("clean");
  });

  it("is a light theme: the Gainers Table and the gainers pages use their light look", () => {
    expect(isLightChatTheme("clean")).toBe(true);
    expect(gainersThemeOf("clean")).toBe("light");
    const page = readFileSync(path.join(root, "components/gainers/GainersPage.tsx"), "utf8");
    expect(page).toContain('s==="clean"?"light"');
    // The page's first paint knows every look, so none of them flashes the device's own shade.
    const script = page.slice(page.indexOf("const themeScript"), page.indexOf("const CountryTag"));
    const [light, dark] = [script.slice(0, script.indexOf('?"light"')), script.slice(script.indexOf('?"light"'))];
    for (const theme of CHAT_THEME_VALUES) expect(gainersThemeOf(theme) === "light" ? light : dark, theme).toContain(`s==="${theme}"`);
    expect(luminance(panel)).toBeGreaterThan(0.95);
    expect(luminance(t("--chat-text"))).toBeLessThan(0.02);
  });

  it("keeps the look's colours", () => {
    expect(tokens).toMatchObject({
      "--chat-panel": "#ffffff",
      "--chat-bg": "#f2f2f7",
      "--chat-panel-raised": "#f7f7fa",
      "--chat-text": "#1d1d1f",
      "--chat-line": "#d9d9de",
      "--chat-palm": "#0b63ce",
      "--chat-error": "#c4302b",
      "--chat-success": "#1b7a37",
      "--chat-dm-received-bg": "#f2f2f5",
      "--chat-header": "rgba(250, 250, 252, 0.9)",
    });
    expect(side).toEqual(hex("#ededf2"));
    // The thinner line: the line mixed 66% into the panel, #e6e6ea give or take one step.
    const thin = rule(pageCss, `${SELECTOR} .header`)["border-bottom-color"];
    expect(thin).toBe("color-mix(in srgb, var(--chat-line) 66%, var(--chat-panel))");
    mix(t("--chat-line"), 0.66, panel).forEach((part, i) => expect(Math.abs(part - hex("#e6e6ea")[i])).toBeLessThanOrEqual(1.5));
    // It adds no colour token of its own: the stage's dark panel over the video sets the chat's
    // tokens again (chatStageTheme.test.ts), and one it did not know would stay light there.
    expect(Object.keys(tokens).filter((name) => name.startsWith("--chat-clean"))).toEqual([]);
  });

  it.each(Object.keys(pairs))("%s is at least 4.5:1", (name) => {
    expect(pairs[name], `${name} ${pairs[name].toFixed(2)}:1`).toBeGreaterThanOrEqual(OTHER);
  });

  it("has one accent, a blue, kept apart from the alert red and the gains green", () => {
    expect(tokens["--chat-palm-fill"]).toBe(tokens["--chat-palm"]);
    expect(tokens["--chat-accent"]).toBe(tokens["--chat-palm"]);
    expect(t("--chat-palm")[2]).toBeGreaterThan(t("--chat-palm")[0] + 80);
    expect(t("--chat-error")[0]).toBeGreaterThan(t("--chat-error")[2] + 100);
    expect(t("--chat-success")[1]).toBeGreaterThan(t("--chat-success")[0] + 60);
  });

  it("is set in the device's own font: nothing is downloaded for it", () => {
    // System font names only, ending in the generic family; no web font is named.
    expect(tokens["--chat-font-ui"]).toMatch(/"SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif$/);
    expect(tokens["--chat-font-ui"]).not.toMatch(/mono|var\(/i);
    const hook = readFileSync(path.join(root, "components/chat/room/useChatTheme.ts"), "utf8");
    expect(hook).toContain('{ value: "clean", label: "Clean", icon: "sun" }');
    // The one runtime font (Paper Mono's) is still asked for by that theme alone.
    expect(hook.match(/ensureChatPaperFont\(\)/g)).toHaveLength(1);
    expect(hook).toContain("if (paperMono) ensureChatPaperFont();");
    for (const css of [pageCss, quadCss, sixCss, composerCss]) expect(css).not.toMatch(/@font-face|woff/);
  });

  it("has rounded shapes: 8px controls, a 12px main panel, a filled blue row for the room you are in", () => {
    expect(tokens["--ui-radius-sm"]).toBe("8px");
    expect(tokens["--ui-radius-md"]).toBe("12px");
    expect(rule(pageCss, `${SELECTOR} .shell`)["border-radius"]).toBe("12px");
    expect(rule(pageCss, `${SELECTOR} .primaryButton`)["border-radius"]).toBe("8px");
    const here = rule(pageCss, `${SELECTOR} .shell:not([data-phone="true"], [data-phone-start="list"]) > .roomTabs > a[aria-current="page"]`);
    expect(here.background).toBe("var(--chat-palm-fill)");
    expect(here.color).toBe("var(--chat-on-fill)");
    expect(here["box-shadow"]).toBe("none");
    expect(sideHover.background).toBe("var(--chat-panel-raised)");
  });

  it("shows which pane or message box is being typed in: the blue edge and the soft ring", () => {
    const ring = "0 0 0 3px rgba(11,99,206,.3)";
    const squeeze = (value: string) => value.replace(/\s+/g, "").replace(/0\./g, ".");
    const field = rule(pageCss, `${SELECTOR} :is(.composer, .nameInput):focus-visible`);
    expect(field["border-color"]).toBe("var(--chat-palm)");
    expect(squeeze(field["box-shadow"])).toBe(squeeze(ring));
    const pane = rule(quadCss, '.page[data-theme="clean"] .pane:focus-within');
    expect(pane["border-color"]).toBe("var(--chat-palm)");
    expect(squeeze(pane["box-shadow"])).toBe(squeeze(ring));
    const box = rule(composerCss, '[data-theme="clean"] .field:has(.input:focus-visible)');
    expect(box["border-color"]).toBe("var(--chat-palm)");
    expect(squeeze(box["box-shadow"])).toBe(squeeze(ring));
    // Six draws its cards with Quad's pane, so the same rule marks a card.
    expect(readFileSync(path.join(root, "components/chat/SixChat.tsx"), "utf8")).toMatch(/className=\{[^}]*quad\.pane/);
  });

  it("changes no other theme: every rule of its own is scoped to Clean", () => {
    for (const [file, css] of Object.entries({ quadCss, sixCss, composerCss })) {
      const mine = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim()).filter((selector) => selector.includes("clean"));
      expect(mine.length, `${file} has Clean rules`).toBeGreaterThan(0);
      for (const selector of mine)
        for (const part of selector.split(/,(?![^()]*\))/)) expect(part, `${file}: ${part}`).toContain('[data-theme="clean"]');
    }
  });

  it("the account may save it once its migration has run", () => {
    // Every theme there was when Clean was added; Juniper and Linden came later, with a migration of
    // their own (checked against the whole list in chatJuniperLinden.test.ts).
    const then = CHAT_THEME_VALUES.slice(0, CHAT_THEME_VALUES.indexOf("clean") + 1);
    expect(then).toHaveLength(7);
    const sql = readFileSync(path.join(root, "supabase/migrations/20270209120000_chat_clean_theme.sql"), "utf8");
    for (const theme of then) expect(sql).toContain(`'${theme}'`);
    const down = readFileSync(path.join(root, "supabase/rollbacks/20270209120000_chat_clean_theme.down.sql"), "utf8");
    expect(down).toContain("set theme = 'light' where theme = 'clean'");
    for (const theme of then.filter((theme) => theme !== "clean")) expect(down).toContain(`'${theme}'`);
  });
});
