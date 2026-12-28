import ReportPage from "@/app/chat/club-reports/[slug]/page";
import { existsSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi, afterEach } from "vitest";
import { GET } from "@/app/api/chat/club/reports/[slug]/route";
import { parseReport } from "@/components/chat/clubReports/parseReport";
import { calculate } from "@/components/chat/clubReports/calculation";
import { loadReport } from "@/lib/club/clubReport";
import { CLUB_REPORTS, isResearchPage, RESEARCH_PAGES, reportOnPage, visibleReports } from "@/lib/club/reports";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: vi.fn() }));
vi.mock("node:fs/promises", () => ({ readFile: mocks.read }));

const report = CLUB_REPORTS.find(({ slug }) => slug === "tiny-vs-bending-spoons")!;
const read = (file: string) => readFileSync("content/club-reports/" + report.slug + "/" + file, "utf8");
const markdown = read("report.md");
const data = JSON.parse(read("charts.json"));
const html = renderToStaticMarkup(parseReport(markdown, data));

it("renders every block, inline emphasis, aligned tables and HTTPS sources", () => {
  for (const tag of [
    "h1",
    "h2",
    "h3",
    "strong",
    "em",
    "ul",
    "ol",
    "li",
    "p",
    "blockquote",
    "details",
    "summary",
    "table",
    "thead",
    "tbody",
    "sup",
    "figure",
    "input",
  ])
    expect(html).toContain("<" + tag);
  expect(html).toContain("text-align:right");
  expect(html).toContain("text-align:left");
  expect(html).toContain("Words worth knowing");
  expect(html).toContain('id="structure"');
  expect(html).toContain('id="calculator"');
  expect(html.match(/data-chart=/g)).toHaveLength(9);
  expect(html.match(/<table/g)).toHaveLength(markdown.match(/^\|---/gm)!.length);
  expect(html).not.toMatch(/\[\[|\*\*|\||\]\(/);
  expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(
    markdown.match(/\]\(https:/g)!.length,
  );
  const unsafe = renderToStaticMarkup(
    parseReport(markdown + "\n\n[unsafe](http://example.com) <script>", data),
  );
  expect(unsafe).not.toMatch(/http:\/\/example|<script>/);
});
it("resolves every source in the article, diagram and figures", () => {
  for (const [, n] of markdown.matchAll(/\[(\d+)\]/g)) expect(html).toContain('href="#source-' + n + '"');
  for (const [, n] of html.matchAll(/href="#source-(\d+)"/g))
    expect(html.split('id="source-' + n + '"')).toHaveLength(2);
  expect(html.match(/id="source-/g)).toHaveLength(34);
});
it.each(CLUB_REPORTS.map(({ slug }) => slug))("%s: every chart, table and source is in place", (slug) => {
  const file = (name: string) => readFileSync("content/club-reports/" + slug + "/" + name, "utf8");
  const text = file("report.md"), charts = JSON.parse(file("charts.json"));
  const page = renderToStaticMarkup(parseReport(text, charts));
  const names = [...text.matchAll(/\[\[chart:(\w+)\]\]/g)].map(([, name]) => name);
  expect(names.length).toBeGreaterThan(0);
  expect(Object.keys(charts).filter((key) => !["tiles", "calculator", "video"].includes(key)).sort()).toEqual([...names].sort());
  expect(page).not.toMatch(/\[\[|\*\*|\||\]\(|undefined|NaN/);
  expect(page).toContain("Words worth knowing");
  const cited = new Set([...page.matchAll(/href="#source-(\d+)"/g)].map(([, n]) => n));
  for (const n of cited) expect(page.split('id="source-' + n + '"')).toHaveLength(2);
  expect([...page.matchAll(/id="source-/g)]).toHaveLength(cited.size);
  if (!charts.video) return;
  expect(page).toContain('src="' + charts.video.src + '"');
  expect(charts.video.src).toMatch(/^https:\/\/customer-sviw2kuatq9gzfo3\.cloudflarestream\.com\/[0-9a-f]{32}\/downloads\/default\.mp4$/);
  expect(existsSync("public" + charts.video.poster)).toBe(true);
  // Captions run in order, never over each other.
  const times = [...file("captions.vtt").matchAll(/^00:(\d\d):([\d.]+) --> 00:(\d\d):([\d.]+)$/gm)].flatMap(([, a, b, c, d]) => [+a * 60 + +b, +c * 60 + +d]);
  expect(file("captions.vtt").startsWith("WEBVTT\n\n")).toBe(true);
  expect(times.length).toBeGreaterThan(20);
  expect(times).toEqual([...times].sort((a, b) => a - b));
});
it("sends a video's captions with the report", async () => {
  mocks.auth.mockResolvedValue(admin);
  mocks.read.mockImplementation(async (path: string) => (path.endsWith(".json") ? '{"video":{"src":"v","poster":"p"}}' : path.endsWith(".vtt") ? "WEBVTT" : "text"));
  expect(await loadReport(report.slug)).toMatchObject({ status: "ok", charts: { video: { src: "v", captions: "WEBVTT" } } });
});
it.each([
  [0, 0, "100.1", "6.4", "0.00"],
  [77, 10, "33.1", "4.9", "2.29"],
  [110, 10, "0.1", "4.1", "3.41"],
  [110, 0, "-9.9", "3.9", "3.75"],
] as const)("matches the valuation case %i minus %i", (money, cost, debt, multiple, price) => {
  const result = calculate(data.calculator, money, cost);
  expect([result.debt.toFixed(1), result.multiple.toFixed(1), result.perShare.toFixed(2)]).toEqual([
    debt,
    multiple,
    price,
  ]);
  expect(result.share).toBeCloseTo((money - cost) / 175.5655, 4);
});
it("uses the reserve defaults and floors the per-share amount", () => {
  expect([data.calculator.proceeds.start, data.calculator.deductions.start]).toEqual([110, 10]);
  expect(calculate(data.calculator, 0, 30).perShare).toBe(0);
});

const member = { ok: true, access: { admin: false, member: ["club-room"] } };
const admin = { ok: true, access: { admin: true, longboard: true } };
afterEach(() => {
  report.released = false;
  vi.resetAllMocks();
});
it.each([
  ["signed out", { ok: false, status: 401 }, false, "signed_out"],
  ["no club", { ok: true, access: { admin: false, member: ["ic"] } }, false, "no_access"],
  ["unreleased", member, false, "missing"],
  ["admin", admin, false, "ok"],
  ["released", member, true, "ok"],
  ["API token", { ...admin, apiToken: true }, true, "no_access"],
] as const)("guards file reads for %s", async (_, auth, released, status) => {
  report.released = released;
  mocks.auth.mockResolvedValue(auth);
  mocks.read.mockResolvedValue("{}");
  expect((await loadReport(report.slug)).status).toBe(status);
  expect(mocks.read).toHaveBeenCalledTimes(status === "ok" ? 2 : 0);
});
it("rejects unknown slugs before reading", async () => {
  mocks.auth.mockResolvedValue(admin);
  expect(await loadReport("unknown")).toEqual({ status: "missing" });
  expect(mocks.read).not.toHaveBeenCalled();
});

const page = (slug = report.slug) => ReportPage({ params: Promise.resolve({ slug }) });
it.each([
  ["visitor", { ok: false, status: 401 }, report.slug, false, "/chat/login?room=club&page=research-" + report.slug],
  ["nonmember", { ok: true, access: { member: ["ic"] } }, report.slug, true, "/chat/access?product=club"],
  ["token", { ...admin, apiToken: true }, report.slug, true, "/chat/access?product=club"],
  ["member, unreleased", member, report.slug, false, "404"],
  ["unknown report", admin, "unknown", true, "404"],
  ["member", member, report.slug, true, "/chat?page=research-" + report.slug],
] as const)("the report's first address for %s", async (_, auth, slug, released, expected) => {
  report.released = released;
  mocks.auth.mockResolvedValue(auth);
  await expect(page(slug)).rejects.toMatchObject({ digest: expect.stringContaining(expected) });
  expect(mocks.read).not.toHaveBeenCalled();
});
it.each([
  ["visitor", { ok: false, status: 401 }, 401],
  ["nonmember", { ok: true, access: { member: ["ic"] } }, 403],
  ["token", { ...admin, apiToken: true }, 403],
  ["busy", { ok: false, status: 503 }, 503],
  ["member", member, 200],
] as const)("the report's data for %s", async (_, auth, status) => {
  report.released = true;
  mocks.auth.mockResolvedValue(auth);
  mocks.read.mockResolvedValueOnce(markdown).mockResolvedValueOnce(JSON.stringify(data));
  const response = await GET({} as never, { params: Promise.resolve({ slug: report.slug }) });
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const body = await response.json();
  if (status === 200) expect(body).toEqual({ markdown, charts: data });
  else expect(Object.keys(body)).toEqual(["error"]);
  expect(mocks.read).toHaveBeenCalledTimes(status === 200 ? 2 : 0);
});
it("names the list and each report, and shows an unreleased one to admins only", () => {
  expect(RESEARCH_PAGES).toEqual(["research", ...CLUB_REPORTS.map((r) => "research-" + r.slug)]);
  expect(["research", "research-" + report.slug, "research-x", "reader", null].map(isResearchPage)).toEqual([true, true, false, false, false]);
  expect([reportOnPage("research"), reportOnPage("research-" + report.slug)]).toEqual([undefined, report]);
  report.released = false;
  expect(visibleReports(false)).not.toContain(report);
  expect(visibleReports(true)).toContain(report);
});
