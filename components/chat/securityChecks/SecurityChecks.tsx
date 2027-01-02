"use client";

import { useEffect, useRef, useState } from "react";
import type { SecurityChecksData } from "@/lib/securityChecks";
import s from "./SecurityChecks.module.css";

const dates = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

function List({ items }: { items: string[] }) {
  return items.length ? <ul>{items.map(item => <li key={item}>{item}</li>)}</ul> : null;
}

export default function SecurityChecks() {
  const box = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<SecurityChecksData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    if (document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    fetch("/api/chat/security-checks", { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(setData)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  // The browser's first anchor lookup can happen before the weekly entries arrive.
  useEffect(() => {
    if (!data) return;
    const jump = () => {
      const page = box.current;
      const target = document.getElementById(location.hash.slice(1));
      if (page && target && page.contains(target)) {
        page.scrollTop += target.getBoundingClientRect().top - page.getBoundingClientRect().top - 20;
      }
    };
    jump();
    window.addEventListener("hashchange", jump);
    return () => window.removeEventListener("hashchange", jump);
  }, [data]);

  return (
    <div className={s.page} ref={box} tabIndex={-1} data-security-checks>
      <article>
        <h1>Security checks</h1>
        {data ? (
          <>
            <p>{data.opening}</p>
            <h2>What we promise</h2>
            {data.policy.map(({ paragraphs, items }, index) => (
              <section key={index}>
                {paragraphs.map(text => <p key={text}>{text}</p>)}
                <List items={items} />
              </section>
            ))}
            <h2>What we check every Friday</h2>
            <List items={data.weekly} />
            <p>{data.review}</p>
            <h2>Week by week</h2>
            {data.entries.map(entry => (
              <section key={entry.date} id={entry.date}>
                <h3>
                  <a href={`#${entry.date}`}>
                    <time dateTime={entry.date}>{dates.format(new Date(entry.date))}</time>
                  </a>
                </h3>
                <p>{entry.summary}</p>
                <dl>
                  <div><dt>Things checked</dt><dd>{entry.looked.length}</dd></div>
                  <div><dt>Found</dt><dd>{entry.found}</dd></div>
                  <div><dt>Fixed</dt><dd>{entry.fixed.length}</dd></div>
                </dl>
                <h4>What we looked at</h4>
                <List items={entry.looked} />
                {entry.fixed.length > 0 && (
                  <>
                    <h4>What we fixed</h4>
                    <ul>
                      {entry.fixed.map(({ title, detail }) => (
                        <li key={title}><strong>{title}</strong><br />{detail}</li>
                      ))}
                    </ul>
                  </>
                )}
                <p><strong>Still open</strong> {entry.open}</p>
                {entry.note && <p>{entry.note}</p>}
              </section>
            ))}
          </>
        ) : failed ? <p role="alert">Could not open Security checks.</p> : <p role="status">Opening Security checks…</p>}
      </article>
    </div>
  );
}
