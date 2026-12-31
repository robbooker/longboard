"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { PayingList } from "@/lib/members/paying";
import MemberLinks from "./MemberLinks";
import base from "./MembersAdmin.module.css";
import styles from "./PayingMembers.module.css";

const numbers = {
  club: "Club members", inner: "Inner Circle members", yearly: "Paying yearly",
  soon: "Renewing in the next 30 days", attention: "Needs attention",
};
const filters = {
  all: "All", yearly: "Yearly", once: "Paid once", attention: "Needs attention", ended: "Ended",
  other: "Has other products", onlyClub: "Only Booker Stock Club",
  mastermind: "Has Mastermind", longboard: "Has Longboard", mastermindAndLongboard: "Has Mastermind and Longboard",
};
type Filter = keyof typeof numbers | keyof typeof filters;

function price(amount: number | null, currency: string | null) {
  if (amount === null) return "Amount unknown";
  return (amount / 100).toLocaleString("en-US", {
    style: "currency", currency: currency || "USD", minimumFractionDigits: amount % 100 ? 2 : 0,
  });
}

export default function PayingMembers() {
  const [data, setData] = useState<PayingList>();
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [theme, setTheme] = useState<"light" | "dark">();
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/admin/members/paying", { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(setData)
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, []);

  const term = query.trim().toLowerCase();
  const rows = data?.members.filter(m =>
    (filter === "all" || m.flags[filter]) && [m.name, m.email].some(value => value?.toLowerCase().includes(term))
  ) ?? [];

  return (
    <div className={base.page} data-theme={theme}>
      <main className={base.container}>
        <MemberLinks />
        <header className={base.header}>
          <div>
            <p className={base.eyebrow}>Member Management</p>
            <h1>Paying members</h1>
          </div>
          <button className={base.themeBtn} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
        </header>
        {!data ? <p role="status">{error ? "Could not load members. Please try again." : "Loading members…"}</p> : (
          <>
            <div className={styles.numbers}>
              {(Object.keys(numbers) as (keyof typeof numbers)[]).map(key => (
                <button key={key} aria-pressed={filter === key} data-count={key} onClick={() => setFilter(key)}>
                  <strong>{data.counts[key]}</strong>{numbers[key]}
                </button>
              ))}
            </div>
            <input className={base.searchInput} type="search" aria-label="Search by name or email"
              placeholder="Search by name or email" value={query} onChange={e => setQuery(e.target.value)} />
            <div className={styles.filters}>
              {(Object.keys(filters) as (keyof typeof filters)[]).map(key => (
                <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{filters[key]}</button>
              ))}
            </div>
            <p className={base.mutedText} role="status">{rows.length} {rows.length === 1 ? "person" : "people"}</p>
            {rows.map(m => (
              <Link className={styles.person} key={m.memberKey} prefetch={false}
                href={`/admin/members?memberKey=${encodeURIComponent(m.memberKey)}`}>
                <span>
                  <strong>{m.name || "No name"}</strong>
                  {m.other.map(product => <span className={styles.tag} key={product} data-other-product={product}>{product}</span>)}
                  <span className={styles.detail}>{m.email}</span>
                </span>
                <span>
                  {m.items.map(item => (
                    <span className={styles.item} key={item.key}>
                      <span>
                        <strong>{item.name}</strong>
                        <span className={styles.detail}>
                          {item.yearly ? "Yearly" : "Paid once"} · {price(item.amount, item.currency)} · Since {item.since}
                        </span>
                      </span>
                      <span className={item.attention ? styles.warning : undefined}>
                        {item.state}
                        {item.removedAccess.map(label => (
                          <span key={label} className={styles.detail}>{label} · Removed by hand</span>
                        ))}
                      </span>
                    </span>
                  ))}
                </span>
              </Link>
            ))}
          </>
        )}
      </main>
    </div>
  );
}
