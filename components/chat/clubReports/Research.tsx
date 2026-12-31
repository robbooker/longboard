"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { RESEARCH_PAGE, reportOnPage, researchPageId, visibleReports } from "@/lib/club/reports";
import type { ReportData } from "./Interactive";
import { parseReport } from "./parseReport";
import s from "./Report.module.css";

type LinkProps = { href: string; onClick: (event: MouseEvent) => void };
type Props = {
  /** The page on screen: the list, or one report (lib/club/reports.ts). */
  page: string;
  admin: boolean;
  openPage: (id: string) => void;
};

/** The page scrolls with the keys at once, also after the link that opened it is gone from the screen. */
function useKeys(page: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (document.activeElement === document.body) page.current?.focus({ preventScroll: true });
  }, [page]);
}

/** Research, under Booker Stock Club in the sidebar: the list of reports, and each report. */
export default function Research({ page, admin, openPage }: Props) {
  const report = reportOnPage(page);
  const link = (id: string): LinkProps => ({
    href: "/chat?page=" + id,
    onClick: (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      openPage(id);
    },
  });
  if (report)
    return (
      <Report name={report.slug} url={"/api/chat/club/reports/" + report.slug} messages={MESSAGES}>
        <a className={s.back} {...link(RESEARCH_PAGE)} data-research-back>
          ← Research
        </a>
      </Report>
    );
  return <List admin={admin} link={link} />;
}

function List({ admin, link }: { admin: boolean; link: (id: string) => LinkProps }) {
  const box = useRef<HTMLDivElement>(null);
  useKeys(box);
  return (
    <div className={s.page} ref={box} tabIndex={-1} data-research="list">
      <header>
        <h1>Research</h1>
        <div className={s.subtitle}>Long reads for Booker Stock Club members.</div>
      </header>
      <ul className={s.list}>
        {visibleReports(admin).map(({ slug, title, line, date, released }) => (
          <li key={slug}>
            <a {...link(researchPageId(slug))} data-research-report={slug}>
              <h2>{title}</h2>
              <span>{line}</span>
              <small>
                {date}
                {!released && " · Not released: admins only"}
              </small>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

const MESSAGES: Record<number, string> = {
  401: "You are signed out. Sign in to chat again to read this report.",
  403: "This report is for Booker Stock Club members.",
  404: "This report is not available.",
};

type ReportProps = {
  /** The page's own name, on its outer box. */
  name: string;
  /** Answers { markdown, charts }. */
  url: string;
  /** What to say for a status that trying again will not change. */
  messages: Record<number, string>;
  children: ReactNode;
};

/** One long read, fetched from `url`: a Research report, or an issue of Big Trades. */
export function Report({ name, url, messages, children }: ReportProps) {
  const [report, setReport] = useState<{ markdown: string; charts: ReportData } | null>(null);
  const [failed, setFailed] = useState("");
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useKeys(box);
  // Where the reader was when they tapped a source number.
  const [from, setFrom] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setFailed("");
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.ok) setReport(await response.json());
        else setFailed(messages[response.status] ?? "Could not open the report.");
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed("Could not open the report.");
      });
    return () => controller.abort();
  }, [url, messages, attempt]);
  // Only this page scrolls, never the chat around it, and the address keeps the report's own link.
  const show = (target: HTMLElement, gap: number) => {
    const page = box.current!;
    page.scrollTop += target.getBoundingClientRect().top - page.getBoundingClientRect().top - gap;
    if (!target.matches("a")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  };
  const jump = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const target = box.current?.querySelector<HTMLElement>(link.hash);
    if (!target) return;
    setFrom(link.closest("nav") ? null : link);
    show(target, 20);
  };
  return (
    <div className={s.page} ref={box} tabIndex={-1} onClick={jump} data-research={name}>
      {children}
      {report ? (
        parseReport(report.markdown, report.charts)
      ) : failed ? (
        <p role="alert">
          {failed}{" "}
          {!Object.values(messages).includes(failed) && (
            <button type="button" className={s.toggle} onClick={() => setAttempt((value) => value + 1)}>
              Try again
            </button>
          )}
        </p>
      ) : (
        <p role="status">Opening the report…</p>
      )}
      {from && (
        <button
          type="button"
          className={s.return}
          onClick={() => {
            show(from, box.current!.clientHeight / 2);
            setFrom(null);
          }}
        >
          Back to where you were
        </button>
      )}
    </div>
  );
}
