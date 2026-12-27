"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { NewsCard } from "@/components/chat/BigNews";
import chat from "@/components/chat/PublicChat.module.css";
import { mediaPath, newsDay, type NewsFields, type NewsTotals } from "@/lib/chatBigNews";
import styles from "./Editor.module.css";

const endpoint = "/api/admin/big-news";
const inputs = [
  ["title", "Title", 60],
  ["line", "Line", 140],
  ["button", "Button text", 24],
  ["href", "Link", undefined],
  ["media", "Picture or clip path (optional)", undefined],
] as const;
async function list(): Promise<NewsTotals[]> {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw new Error();
  return (await response.json()).items;
}
export default function Editor({ defaultDay }: { defaultDay: string }) {
  const blank: NewsFields = {
    title: "",
    line: "",
    button: "",
    href: "",
    media: null,
    audience: "everyone",
    last_day: defaultDay,
  };
  const [fields, setFields] = useState(blank);
  const [id, setId] = useState<string | null>(null);
  const [items, setItems] = useState<NewsTotals[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => {
    list()
      .then(setItems)
      .catch(() => setStatus("Could not load big news. Please refresh."));
  }, []);
  function edit(row?: NewsTotals) {
    setId(row?.id ?? null);
    setFields(
      row
        ? {
            title: row.title,
            line: row.line,
            button: row.button,
            href: row.href,
            media: row.media,
            audience: row.audience,
            last_day: row.last_day,
          }
        : blank,
    );
    setStatus("");
    window.scrollTo(0, 0);
  }
  async function write(action: string, target = id) {
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: target, ...(action === "stop" ? {} : { fields }) }),
      });
      const data = await response.json();
      if (!response.ok) {
        setStatus(data.error);
        return;
      }
      if (action !== "stop") setId(data.id);
      setItems(await list());
      setStatus(action === "show" ? "Showing now." : action === "stop" ? "Stopped showing." : "Saved.");
    } catch {
      setStatus("Could not confirm the change. Please refresh.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className={chat.themeScope} data-theme="dark">
      <div className={styles.page}>
        <Link href="/admin">← Admin</Link>
        <h1>Big news</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void write((e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") || "save");
          }}
        >
          <fieldset disabled={busy}>
            <legend>{id ? "Edit news" : "New item"}</legend>
            {inputs.map(([name, label, maxLength]) => (
              <label key={name}>
                {label}
                <input
                  required={name !== "media"}
                  maxLength={maxLength}
                  value={fields[name] ?? ""}
                  placeholder={
                    name === "href"
                      ? "/chat?page=grok-bot"
                      : name === "media"
                        ? "/chat/guide.webp"
                        : undefined
                  }
                  onChange={(e) =>
                    setFields({ ...fields, [name]: e.target.value || (name === "media" ? null : "") })
                  }
                />
              </label>
            ))}
            <label>
              Who sees it
              <select
                value={fields.audience}
                onChange={(e) => setFields({ ...fields, audience: e.target.value as NewsFields["audience"] })}
              >
                <option value="everyone">Everyone</option>
                <option value="bot">Members who can use Your Bot</option>
                <option value="admins">Admins only</option>
              </select>
            </label>
            <label>
              Last day to show it (New York)
              <input
                type="date"
                required
                value={fields.last_day}
                onChange={(e) => setFields({ ...fields, last_day: e.target.value })}
              />
            </label>
          </fieldset>
          <h2>Preview</h2>
          <NewsCard
            item={{
              ...fields,
              title: fields.title || "Title",
              line: fields.line || "Line",
              button: fields.button || "Button text",
              media: mediaPath.safeParse(fields.media).success ? fields.media : null,
            }}
          />
          <div className={styles.actions}>
            <button disabled={busy} value="save">
              Save
            </button>
            <button disabled={busy} value="show">
              Show it now
            </button>
            {id && (
              <button disabled={busy} type="button" onClick={() => edit()}>
                New item
              </button>
            )}
          </div>
        </form>
        <p role="status">{status}</p>
        <h2>All items</h2>
        {items.map((row) => (
          <article key={row.id}>
            <div>
              <strong>{row.title}</strong> ·{" "}
              {row.shown_at ? (row.last_day < newsDay() ? "Expired" : "Showing") : "Draft"}
              <div>
                {row.opened} opened · {row.closed} closed
              </div>
            </div>
            <button disabled={busy} onClick={() => edit(row)}>
              Edit
            </button>
            {row.shown_at && (
              <button disabled={busy} onClick={() => write("stop", row.id)}>
                Stop showing it
              </button>
            )}
          </article>
        ))}
      </div>
    </main>
  );
}
