// Pages with a secret in their address are kept out of Google Analytics (lib/analyticsOptOut.ts).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { GA_MEASUREMENT_ID, analyticsOptOutScript } from "@/lib/analyticsOptOut";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("the analytics off switch", () => {
  it("sets Google's own off flag for the site's measurement id, and nothing else", () => {
    const window: Record<string, unknown> = {};
    runInNewContext(analyticsOptOutScript(), { window });
    expect(window).toEqual({ [`ga-disable-${GA_MEASUREMENT_ID}`]: true });
  });

  it("is for the same measurement id the root layout loads", () => {
    const ids = read("app/layout.tsx").match(/gaId="([^"]+)"/g);
    expect(ids).toEqual([`gaId="${GA_MEASUREMENT_ID}"`]);
  });

  it("never throws on the page, even where window cannot be written", () => {
    expect(() => runInNewContext(analyticsOptOutScript(), { window: Object.freeze({}) })).not.toThrow();
    expect(() => runInNewContext(analyticsOptOutScript(), {})).not.toThrow();
  });

  it("only ever carries a measurement id", () => {
    for (const bad of ["", "G-1\"];alert(1)//", "UA-1", "g-abc", "G-AB C"]) expect(() => analyticsOptOutScript(bad)).toThrow();
    expect(analyticsOptOutScript("G-ABC123")).toBe('try{window["ga-disable-G-ABC123"]=true}catch(e){}');
  });
});

describe("pages with a secret in their address", () => {
  /** Every page whose own path has a [token]-like part. */
  const SECRET_PART = /^\[(token|code|key|secret)\]$/;
  function secretPages(dir: string, secret = false, out: string[] = []): string[] {
    for (const entry of readdirSync(join(process.cwd(), dir))) {
      const path = `${dir}/${entry}`;
      if (statSync(join(process.cwd(), path)).isDirectory()) secretPages(path, secret || SECRET_PART.test(entry), out);
      else if (secret && entry === "page.tsx") out.push(path);
    }
    return out;
  }

  it("the invite page switches analytics off in its own HTML, ahead of everything else it renders", () => {
    const page = read("app/invite/[token]/page.tsx");
    const off = page.indexOf("<script dangerouslySetInnerHTML={{ __html: analyticsOptOutScript() }} />");
    expect(off).toBeGreaterThan(-1);
    expect(off).toBeLessThan(page.indexOf("<InviteClaimClient"));
    // A server page: the script is in the HTML the browser reads, not added later by the app.
    expect(page).not.toContain('"use client"');
  });

  it("every such page does (a new one cannot be added without it)", () => {
    const pages = secretPages("app");
    expect(pages).toContain("app/invite/[token]/page.tsx");
    for (const page of pages) expect(read(page), page).toContain("analyticsOptOutScript()");
  });
});
