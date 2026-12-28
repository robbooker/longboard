import ReportPage from "@/app/chat/club-reports/[slug]/page";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi, afterEach } from "vitest";
import { parseReport } from "@/app/chat/club-reports/parseReport";
import { calculate } from "@/app/chat/club-reports/calculation";
import { loadReport, report } from "@/lib/club/clubReport";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: vi.fn() }));
vi.mock("node:fs/promises", () => ({ readFile: mocks.read }));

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
  expect(await loadReport("unknown")).toEqual({ status: "missing" });
  expect(mocks.read).not.toHaveBeenCalled();
});

const page = (slug = report.slug) => ReportPage({ params: Promise.resolve({ slug }) });
it.each([
  ["visitor", { ok: false, status: 401 }, report.slug, "/chat/login?room=club"],
  ["nonmember", { ok: true, access: { member: ["ic"] } }, report.slug, "/chat/access?product=club"],
  ["token", { ...admin, apiToken: true }, report.slug, "/chat/access?product=club"],
  ["member", member, report.slug, "404"],
  ["unknown report", admin, "unknown", "404"],
] as const)("page response for %s", async (_, auth, slug, expected) => {
  mocks.auth.mockResolvedValue(auth);
  await expect(page(slug)).rejects.toMatchObject({ digest: expect.stringContaining(expected) });
  expect(mocks.read).not.toHaveBeenCalled();
});
it.each([false, true])("page renders authorized report with released=%s", async (released) => {
  report.released = released;
  mocks.auth.mockResolvedValue(released ? member : admin);
  mocks.read.mockResolvedValueOnce(markdown).mockResolvedValueOnce(JSON.stringify(data));
  expect(renderToStaticMarkup(await page())).toBe(html);
});
