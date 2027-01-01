"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MemberAccessRow,
  MemberDetail,
  MemberSummary,
} from "@/lib/members/admin";
import { PRODUCT_LABELS, TAG_PRODUCTS } from "@/lib/members/products";
import MemberLinks from "./MemberLinks";
import styles from "./MembersAdmin.module.css";

type AccessOption = { key: string; label: string };

type BulkTagResult = {
  tag: string;
  added: number;
  alreadyHad: number;
  notFound: string[];
  notAllowed: number;
};

const BULK_TAG_MAX_EMAILS = 200;
const SS_MASTERMIND_KEY = "ss-mastermind";
const SS_MASTERMIND_NOTE =
  "Given by hand, so it does not follow their ShortScout membership. It ends on the date you pick.";

/** A day `days` from today as YYYY-MM-DD in the manager's own time zone (what a date box shows). */
function dateInputDaysFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The moment a picked end date means: the end of that day where the manager is. Sending the bare
 * date would end access at midnight UTC, the evening BEFORE the picked day in US time zones, and
 * the card would then show the day before.
 */
function endOfPickedDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const end = new Date(`${value}T23:59:59`);
  return Number.isFinite(end.getTime()) ? end : null;
}

function isFutureDateInput(value: string): boolean {
  const end = endOfPickedDay(value);
  return !!end && end.getTime() > Date.now();
}

function parseBulkEmails(raw: string): string[] {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const email = part.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }
  return emails;
}

type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

const formatDay = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "—";

const formatDateTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

const formatCentralDateTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/Chicago",
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      })
    : "—";

const formatMoney = (amount: number | null, currency: string | null) =>
  amount === null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: (currency ?? "usd").toUpperCase(),
      }).format(amount / 100);

function memberLabel(member: Pick<MemberDetail, "name" | "displayName" | "email">): string {
  return member.name ?? member.displayName ?? member.email ?? "this member";
}

function welcomeSummary(welcome: NonNullable<MemberDetail["welcome"]>): {
  text: string;
  tone: "ok" | "danger" | "muted";
} {
  const via = welcome.kind === "longboard" ? " (Rob Booker account)" : "";
  switch (welcome.status) {
    case "sent":
      return { text: `Welcome sent ${formatDay(welcome.sentAt)}${via}`, tone: "ok" };
    case "failed":
      return { text: "Welcome email failed", tone: "danger" };
    case "pending":
      return { text: "Welcome sending", tone: "muted" };
    case "not_needed":
      return { text: "Welcome not needed", tone: "muted" };
    default:
      return { text: "Welcome not sent", tone: "muted" };
  }
}

/** #574: Member Management dashboard for Rob Booker Chat. */
export default function MembersAdmin({ initialKey }: { initialKey?: string }) {
  const [theme, setTheme] = useState<"auto" | "light" | "dark">("auto");
  const [product, setProduct] = useState("");
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<MemberSummary[]>([]);
  const [moreCount, setMoreCount] = useState(0);
  const [moreIsFloor, setMoreIsFloor] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const [accessOptions, setAccessOptions] = useState<AccessOption[]>([]);
  const [knownTags, setKnownTags] = useState<string[]>([]);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [member, setMember] = useState<MemberDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedTag, setSelectedTag] = useState("");
  const [bulkTag, setBulkTag] = useState("");
  const [bulkEmailsRaw, setBulkEmailsRaw] = useState("");
  const [bulkResult, setBulkResult] = useState<BulkTagResult | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [grantForm, setGrantForm] = useState({ key: "", endsAt: "", note: "" });
  const [showNewGrant, setShowNewGrant] = useState(false);
  const [newGrantForm, setNewGrantForm] = useState({ email: "", key: "", endsAt: "", note: "" });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [copiedShortScoutId, setCopiedShortScoutId] = useState(false);

  const searchSeq = useRef(0);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const openMemberKeyRef = useRef<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    openMemberKeyRef.current = member?.memberKey ?? selectedKey;
  }, [member, selectedKey]);

  useEffect(() => {
    setCopiedShortScoutId(false);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [member?.memberKey]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyShortScoutId = async (id: string) => {
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(id);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      try {
        const ta = document.createElement("textarea");
        ta.value = id;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      setError("Could not copy the ShortScout user ID. You can select and copy it directly.");
      return;
    }
    setError(null);
    setCopiedShortScoutId(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedShortScoutId(false), 2000);
  };

  // Load access options and known tags once (no member list loaded on open).
  useEffect(() => {
    let alive = true;
    void fetch("/api/admin/members", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!alive || !body) return;
        const opts = Array.isArray(body.accessOptions) ? (body.accessOptions as AccessOption[]) : [];
        const tags = Array.isArray(body.knownTags) ? (body.knownTags as string[]) : [];
        setAccessOptions(opts);
        setKnownTags(tags);
        if (tags.length) {
          setBulkTag((prev) => (prev && tags.includes(prev) ? prev : tags[0]));
        }
        if (opts.length) {
          setGrantForm((prev) => (prev.key ? prev : { ...prev, key: opts[0].key }));
          setNewGrantForm((prev) => (prev.key ? prev : { ...prev, key: opts[0].key }));
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Debounced search (300 ms). Under two letters clears results and does not query the server.
  useEffect(() => {
    const trimmed = query.trim();
    if (!product && trimmed.length < 2) {
      searchSeq.current += 1;
      setSearching(false);
      setHasSearched(false);
      setResults([]);
      setMoreCount(0);
      setMoreIsFloor(false);
      return;
    }

    const seq = ++searchSeq.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      setError(null);
      const response = await fetch("/api/admin/members", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ query: trimmed, product, offset }),
      }).catch(() => null);
      if (seq !== searchSeq.current) return;
      const body = await response?.json().catch(() => null);
      setSearching(false);
      setHasSearched(true);
      if (!response?.ok || !body) {
        setError("Search could not load right now. Please try again.");
        setResults([]);
        setMoreCount(0);
        setMoreIsFloor(false);
        return;
      }
      // The last person on a later page may have just left this product.
      if (product && offset > 0 && !body.members?.length) {
        setOffset(0);
        return;
      }
      setResults(Array.isArray(body.members) ? (body.members as MemberSummary[]) : []);
      setMoreCount(typeof body.more === "number" ? body.more : 0);
      setMoreIsFloor(body.moreIsFloor === true);
    }, 300);

    return () => clearTimeout(timer);
  }, [query, product, offset, refresh]);

  const loadMemberDetail = useCallback(async (memberKey: string, opts?: { silent?: boolean }) => {
    setSelectedKey(memberKey);
    if (!opts?.silent) setLoadingDetail(true);
    setError(null);
    const response = await fetch("/api/admin/members/detail", {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ memberKey }),
    }).catch(() => null);
    const body = await response?.json().catch(() => null);
    if (!opts?.silent) setLoadingDetail(false);
    if (!response?.ok || !body?.member) {
      setError("Could not open this member right now. Please try again.");
      return;
    }
    const detail = body.member as MemberDetail;
    setMember(detail);
    if (opts?.silent) setRefresh(n => n + 1);
    if (Array.isArray(body.accessOptions)) {
      setAccessOptions(body.accessOptions);
      if (body.accessOptions.length) {
        setGrantForm((prev) => (prev.key ? prev : { ...prev, key: body.accessOptions[0].key }));
        setNewGrantForm((prev) => (prev.key ? prev : { ...prev, key: body.accessOptions[0].key }));
      }
    }
    if (Array.isArray(body.knownTags)) {
      setKnownTags(body.knownTags);
      if (body.knownTags.length) {
        setBulkTag((prev) => (prev && body.knownTags.includes(prev) ? prev : body.knownTags[0]));
      }
      const available = (body.knownTags as string[]).filter((t) => !detail.tags.includes(t));
      setSelectedTag(available[0] ?? "");
    }
  }, []);

  useEffect(() => {
    if (initialKey) void loadMemberDetail(initialKey);
  }, [initialKey, loadMemberDetail]);

  // Keep the Add tag picker pointing at an available tag when the open card refreshes.
  const availableTags = member ? knownTags.filter((t) => !member.tags.includes(t)) : knownTags;
  useEffect(() => {
    if (!availableTags.includes(selectedTag)) {
      setSelectedTag(availableTags[0] ?? "");
    }
  }, [availableTags, selectedTag]);

  useEffect(() => {
    if (knownTags.length && !knownTags.includes(bulkTag)) {
      setBulkTag(knownTags[0]);
    }
  }, [knownTags, bulkTag]);

  const bulkEmails = parseBulkEmails(bulkEmailsRaw);
  const bulkTooMany = bulkEmails.length > BULK_TAG_MAX_EMAILS;

  // Modal keyboard focus & Escape close.
  useEffect(() => {
    if (!confirmReq) return;
    confirmBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setConfirmReq(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmReq, busy]);

  const runConfirmed = async () => {
    if (!confirmReq) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await confirmReq.run();
      setConfirmReq(null);
    } finally {
      setBusy(false);
    }
  };

  const askBulkAddTag = (tag: string, emails: string[]) => {
    if (!tag || emails.length === 0) return;
    if (emails.length > BULK_TAG_MAX_EMAILS) {
      setBulkError(`Please enter ${BULK_TAG_MAX_EMAILS} emails or fewer at a time.`);
      return;
    }
    const count = emails.length;
    setBulkError(null);
    setConfirmReq({
      title: "Add tag",
      message: `Add the tag ${tag} to ${count} ${count === 1 ? "person" : "people"}?`,
      confirmLabel: "Add tag",
      run: async () => {
        setBulkResult(null);
        setBulkError(null);
        const res = await fetch("/api/admin/members/bulk-tag", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tag, emails }),
        }).catch(() => null);
        const body = await res?.json().catch(() => null);
        if (!res?.ok || !body) {
          if (body?.error === "too_many_emails") {
            setBulkError(`Please enter ${BULK_TAG_MAX_EMAILS} emails or fewer at a time.`);
          } else if (body?.error === "unknown_tag") {
            setBulkError("Choose a tag from the list and try again.");
          } else {
            setBulkError("Could not add that tag right now. Please try again.");
          }
          return;
        }
        setBulkResult({
          tag: typeof body.tag === "string" ? body.tag : tag,
          added: typeof body.added === "number" ? body.added : 0,
          alreadyHad: typeof body.alreadyHad === "number" ? body.alreadyHad : 0,
          notFound: Array.isArray(body.notFound) ? (body.notFound as string[]) : [],
          notAllowed: typeof body.notAllowed === "number" ? body.notAllowed : 0,
        });
        const openKey = openMemberKeyRef.current;
        if (openKey) {
          await loadMemberDetail(openKey, { silent: true });
        }
      },
    });
  };

  const askProduct = (email: string, key: string, remove: boolean) => {
    const action = remove ? "Remove" : "Add";
    setConfirmReq({
      title: action + " product tag",
      message: `${action} the ${PRODUCT_LABELS[key]} tag ${remove ? "from" : "for"} ${email}? This does not change room access.`,
      confirmLabel: action + " product tag",
      run: async () => {
        const response = await fetch("/api/admin/members/products", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, product: key, action: remove ? "remove" : "add" }),
        }).catch(() => null);
        const body = await response?.json().catch(() => null);
        if (!response?.ok || !body?.personId) {
          setError("Could not change the product tag. Check the address and try again.");
          return;
        }
        setNotice((remove ? "Removed " : "Added ") + PRODUCT_LABELS[key] + " tag.");
        setOffset(0);
        await loadMemberDetail(`mp:${body.personId}`, { silent: true });
      },
    });
  };

  const askAddTag = (tag: string) => {
    if (!member?.longboardUserId || !tag) return;
    const who = memberLabel(member);
    const userId = member.longboardUserId;
    const key = member.memberKey;
    setConfirmReq({
      title: "Add tag",
      message: `Add the tag ${tag} to ${who}?`,
      confirmLabel: "Add tag",
      run: async () => {
        const res = await fetch("/api/admin/members/tags", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId, tag }),
        }).catch(() => null);
        if (!res?.ok) {
          setError("Could not add that tag. Please try again.");
          return;
        }
        setNotice(`Added tag ${tag}.`);
        await loadMemberDetail(key, { silent: true });
      },
    });
  };

  const askRemoveTag = (tag: string) => {
    if (!member?.longboardUserId) return;
    const who = memberLabel(member);
    const userId = member.longboardUserId;
    const key = member.memberKey;
    setConfirmReq({
      title: "Remove tag",
      message: `Remove the tag ${tag} from ${who}?`,
      confirmLabel: "Remove tag",
      danger: true,
      run: async () => {
        const res = await fetch("/api/admin/members/tags", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId, tag }),
        }).catch(() => null);
        if (!res?.ok) {
          setError("Could not remove that tag. Please try again.");
          return;
        }
        setNotice(`Removed tag ${tag}.`);
        await loadMemberDetail(key, { silent: true });
      },
    });
  };

  const askGiveAccess = (
    targetEmail: string,
    whoLabel: string,
    accessKey: string,
    endsAt: string,
    note: string,
    onSuccess: (memberKey: string | null) => Promise<void>,
  ) => {
    const optLabel = accessOptions.find((o) => o.key === accessKey)?.label ?? accessKey;
    setConfirmReq({
      title: "Give access",
      message: `Give ${optLabel} access to ${whoLabel}?`,
      confirmLabel: "Give access",
      run: async () => {
        const res = await fetch("/api/admin/members/entitlements", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: targetEmail,
            key: accessKey,
            ends_at: endOfPickedDay(endsAt)?.toISOString() ?? null,
            note: note.trim() || null,
          }),
        }).catch(() => null);
        const body = await res?.json().catch(() => null);
        if (!res?.ok) {
          setError(
            body?.error === "end_date_required"
              ? "Pick a future end date for SS Mastermind rooms."
              : "Could not give access. Check the email and end date and try again.",
          );
          return;
        }
        setNotice(`Gave ${optLabel} access.`);
        await onSuccess(typeof body?.memberKey === "string" ? body.memberKey : null);
      },
    });
  };

  const askRemoveAccess = (row: MemberAccessRow) => {
    if (!member) return;
    const who = memberLabel(member);
    const key = member.memberKey;
    setConfirmReq({
      title: "Remove access",
      message: `Remove ${row.label} access from ${who}?`,
      confirmLabel: "Remove access",
      danger: true,
      run: async () => {
        const res = await fetch("/api/admin/members/entitlements", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "revoke", id: row.id }),
        }).catch(() => null);
        if (!res?.ok) {
          setError("Could not remove that access. Please try again.");
          return;
        }
        setNotice(`Removed ${row.label} access.`);
        await loadMemberDetail(key, { silent: true });
      },
    });
  };

  const askResendWelcome = () => {
    if (!member?.welcome) return;
    const who = memberLabel(member);
    const personId = member.welcome.personId;
    const key = member.memberKey;
    setConfirmReq({
      title: "Resend welcome",
      message: `Send a new welcome email to ${who}?`,
      confirmLabel: "Send welcome",
      run: async () => {
        const res = await fetch("/api/admin/members/welcome", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ person_id: personId }),
        }).catch(() => null);
        if (!res?.ok) {
          setError("The welcome email could not be sent right now.");
          return;
        }
        setNotice("Welcome email sent.");
        await loadMemberDetail(key, { silent: true });
      },
    });
  };

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  return (
    <div
      className={styles.page}
      data-member-management-root="true"
      data-theme={theme === "auto" ? undefined : theme}
    >
      <div className={styles.container}>
        <MemberLinks />
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>Rob Booker Chat</p>
            <h1>Member Management</h1>
            <p className={styles.sub}>
              Search by name or email to check a member’s tags, access, and open rooms, or update them right away.
            </p>
          </div>
          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.secondaryBtn}
              aria-expanded={showNewGrant}
              onClick={() => setShowNewGrant((open) => !open)}
            >
              {showNewGrant ? "Hide new email form" : "Give access to a new email"}
            </button>
            <button
              type="button"
              className={styles.themeBtn}
              onClick={toggleTheme}
              aria-label="Switch color theme"
            >
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </button>
          </div>
        </header>

        {showNewGrant && (
          <section className={styles.newGrantPanel} aria-label="Give access to a new email">
            <h2 className={styles.newGrantTitle}>Give access to someone not listed yet</h2>
            <p className={styles.newGrantSub}>
              Enter their email address and choose what to open. Their card will open right after.
            </p>
            <form
              className={styles.inlineForm}
              onSubmit={(e) => {
                e.preventDefault();
                const email = newGrantForm.email.trim();
                if (!email || !newGrantForm.key) return;
                if (newGrantForm.key === SS_MASTERMIND_KEY && !isFutureDateInput(newGrantForm.endsAt)) {
                  setError("Pick a future end date for SS Mastermind rooms.");
                  return;
                }
                askGiveAccess(
                  email,
                  email,
                  newGrantForm.key,
                  newGrantForm.endsAt,
                  newGrantForm.note,
                  async (memberKey) => {
                    setNewGrantForm((prev) => ({
                      ...prev,
                      email: "",
                      endsAt: prev.key === SS_MASTERMIND_KEY ? dateInputDaysFromToday(30) : "",
                      note: "",
                    }));
                    setShowNewGrant(false);
                    if (memberKey) await loadMemberDetail(memberKey);
                  },
                );
              }}
            >
              <input
                className={`${styles.field} ${styles.fieldGrow}`}
                type="email"
                required
                aria-label="Email address"
                placeholder="Email address"
                value={newGrantForm.email}
                onChange={(e) => setNewGrantForm((prev) => ({ ...prev, email: e.target.value }))}
              />
              <select
                className={styles.field}
                aria-label="Access to give"
                value={newGrantForm.key}
                onChange={(e) => {
                  const nextKey = e.target.value;
                  setNewGrantForm((prev) => ({
                    ...prev,
                    key: nextKey,
                    endsAt:
                      nextKey === SS_MASTERMIND_KEY
                        ? dateInputDaysFromToday(30)
                        : prev.key === SS_MASTERMIND_KEY
                          ? ""
                          : prev.endsAt,
                  }));
                }}
              >
                {accessOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <label className={styles.dateLabel}>
                <span>{newGrantForm.key === SS_MASTERMIND_KEY ? "Ends (required)" : "Ends (optional)"}</span>
                <input
                  className={styles.field}
                  type="date"
                  required={newGrantForm.key === SS_MASTERMIND_KEY}
                  min={newGrantForm.key === SS_MASTERMIND_KEY ? dateInputDaysFromToday(1) : undefined}
                  value={newGrantForm.endsAt}
                  onChange={(e) => setNewGrantForm((prev) => ({ ...prev, endsAt: e.target.value }))}
                />
              </label>
              <input
                className={`${styles.field} ${styles.fieldGrow}`}
                type="text"
                aria-label="Note (optional)"
                placeholder="Note (optional)"
                value={newGrantForm.note}
                onChange={(e) => setNewGrantForm((prev) => ({ ...prev, note: e.target.value }))}
              />
              <button
                type="submit"
                className={styles.primaryBtn}
                disabled={
                  busy ||
                  !newGrantForm.key ||
                  !newGrantForm.email.trim() ||
                  (newGrantForm.key === SS_MASTERMIND_KEY && !isFutureDateInput(newGrantForm.endsAt))
                }
              >
                Give access
              </button>
            </form>
            {newGrantForm.key === SS_MASTERMIND_KEY && (
              <p className={styles.grantHint} data-ss-mastermind-note="true">
                {SS_MASTERMIND_NOTE}
              </p>
            )}
          </section>
        )}

        <section className={styles.searchPanel} aria-label="Search members">
          <label className={styles.searchLabel} htmlFor="member-product">Filter by product</label>
          <select id="member-product" className={styles.field} value={product}
            onChange={e => { setProduct(e.target.value); setOffset(0); }}>
            <option value="">All products</option>
            {Object.entries(PRODUCT_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <label className={styles.searchLabel} htmlFor="member-search-input">
            Find a member
          </label>
          <div className={styles.searchRow}>
            <input
              id="member-search-input"
              className={styles.searchInput}
              type="search"
              placeholder="Search by name, email, chat name, or ShortScout user ID"
              aria-label="Search by name or email"
              autoComplete="off"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setOffset(0); }}
            />
            {query && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => {
                  setQuery("");
                  setOffset(0);
                  setNotice(null);
                  setError(null);
                }}
              >
                Clear
              </button>
            )}
          </div>
          {!product && query.trim().length < 2 && (
            <p className={styles.searchHint}>
              {query.trim()
                ? "Keep typing: at least two letters."
                : "Type a member’s name, email, chat name, or ShortScout user ID to get started."}
            </p>
          )}
        </section>

        <section className={styles.bulkPanel} aria-label="Add a tag to many people" data-bulk-tag-panel="true">
          <details className={styles.bulkDisclosure} data-bulk-tag-disclosure="true">
            <summary className={styles.disclosureSummary}>
              <span>Add a tag to many people</span>
              <span aria-hidden="true">▾</span>
            </summary>
            <div className={styles.disclosureBody}>
              <form
                className={styles.bulkForm}
                onSubmit={(e) => {
                  e.preventDefault();
                  askBulkAddTag(bulkTag, bulkEmails);
                }}
              >
                <div className={styles.bulkFieldGroup}>
                  <label className={styles.bulkLabel} htmlFor="bulk-tag-select">
                    Tag
                  </label>
                  <select
                    id="bulk-tag-select"
                    className={styles.field}
                    aria-label="Choose a tag for many people"
                    value={bulkTag}
                    onChange={(e) => setBulkTag(e.target.value)}
                    disabled={busy || knownTags.length === 0}
                  >
                    {knownTags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </div>

                <div className={styles.bulkFieldGroup}>
                  <label className={styles.bulkLabel} htmlFor="bulk-tag-emails">
                    Emails, one per line
                  </label>
                  <textarea
                    id="bulk-tag-emails"
                    className={styles.textarea}
                    rows={5}
                    placeholder={"pat@example.com\nsam@example.com"}
                    value={bulkEmailsRaw}
                    onChange={(e) => {
                      setBulkEmailsRaw(e.target.value);
                      if (bulkError) setBulkError(null);
                    }}
                    disabled={busy}
                  />
                </div>

                <div className={styles.bulkFooter}>
                  <span className={styles.bulkCount} data-bulk-email-count="true">
                    {bulkEmails.length} {bulkEmails.length === 1 ? "email" : "emails"}
                    {bulkTooMany ? ` (up to ${BULK_TAG_MAX_EMAILS} at a time)` : ""}
                  </span>
                  <button
                    type="submit"
                    className={styles.primaryBtn}
                    disabled={busy || !bulkTag || bulkEmails.length === 0 || bulkTooMany}
                  >
                    Add tag
                  </button>
                </div>
              </form>

              {bulkError && (
                <p className={`${styles.statusBar} ${styles.errorBox}`} role="alert">
                  {bulkError}
                </p>
              )}

              {bulkResult && (
                <div className={styles.bulkResult} role="status" data-bulk-tag-result="true">
                  <p className={styles.bulkResultSummary}>
                    {bulkResult.added} added. {bulkResult.alreadyHad} already had it.
                    {bulkResult.notFound.length > 0
                      ? ` ${bulkResult.notFound.length} not found:`
                      : " 0 not found."}
                  </p>
                  {bulkResult.notFound.length > 0 && (
                    <ul className={styles.bulkNotFoundList} data-bulk-not-found="true">
                      {bulkResult.notFound.map((email) => (
                        <li key={email}>{email}</li>
                      ))}
                    </ul>
                  )}
                  {bulkResult.notAllowed > 0 && (
                    <p className={styles.bulkResultNote}>
                      {bulkResult.notAllowed} skipped (bot accounts)
                    </p>
                  )}
                </div>
              )}
            </div>
          </details>
        </section>

        {error && (
          <p className={`${styles.statusBar} ${styles.errorBox}`} role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className={`${styles.statusBar} ${styles.noticeBox}`} role="status">
            {notice}
          </p>
        )}

        <details className={styles.section}>
          <summary>Add a product tag by email</summary>
          <p className={styles.mutedText}>Product tags do not open rooms or send email.</p>
          <form className={styles.inlineForm} onSubmit={event => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            askProduct(String(fields.get("email")).trim(), String(fields.get("product")), false);
          }}>
            <input required type="email" className={styles.field} name="email" aria-label="Product tag email" placeholder="Email address" />
            <select name="product" aria-label="Product tag to add" className={styles.field}>
              {TAG_PRODUCTS.map(key => <option key={key} value={key}>{PRODUCT_LABELS[key]}</option>)}
            </select>
            <button type="submit" disabled={busy} className={styles.secondaryBtn}>Add product tag</button>
          </form>
        </details>

        {searching && <p className={styles.mutedText}>Searching…</p>}

        {!searching && hasSearched && results.length === 0 && (
          <p className={styles.mutedText}>No members matched that search.</p>
        )}

        {!searching && results.length > 0 && (
          <section className={styles.resultsSection} aria-label="Search results">
            <h2 className={styles.resultsHeading}>
              Search results ({results.length}
              {moreCount > 0 ? ` shown` : ""})
            </h2>
            <ul className={styles.resultsList}>
              {results.map((item) => {
                const primary =
                  item.name ??
                  item.displayName ??
                  item.email ??
                  (item.signInMethods.some((m) => m.id === "shortscout") ? "ShortScout member" : "Unnamed member");
                const secondaryParts = [
                  item.email && item.email !== primary ? item.email : null,
                  item.displayName && item.displayName !== primary ? `Chat: ${item.displayName}` : null,
                ].filter(Boolean);
                const isSelected = selectedKey === item.memberKey;
                return (
                  <li key={item.memberKey}>
                    <button
                      type="button"
                      className={`${styles.resultButton} ${isSelected ? styles.resultButtonActive : ""}`}
                      data-member-result={item.memberKey}
                      onClick={() => void loadMemberDetail(item.memberKey)}
                    >
                      <span className={styles.resultMain}>
                        <span className={styles.resultPrimary}>{primary}</span>
                        {secondaryParts.length > 0 && (
                          <span className={styles.resultSecondary}>{secondaryParts.join(" · ")}</span>
                        )}
                      </span>
                      <span className={styles.resultMeta}>
                        {item.signInMethods.map((m) => (
                          <span key={m.id} className={styles.pill}>
                            {m.label}
                          </span>
                        ))}
                        {!item.hasChatProfile && (
                          <span className={`${styles.pill} ${styles.pillMuted}`}>No chat profile</span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {product && offset > 0 && <button className={styles.secondaryBtn} onClick={() => setOffset(offset - 25)}>Previous page</button>}
            {product && moreCount > 0 && <button className={styles.secondaryBtn} onClick={() => setOffset(offset + 25)}>Next page</button>}
            {!product && moreCount > 0 && (
              <p className={styles.moreNotice} data-more-count={moreCount}>
                {moreCount}
                {moreIsFloor ? "+" : ""} more, keep typing
              </p>
            )}
          </section>
        )}

        {loadingDetail && <p className={styles.mutedText}>Opening member card…</p>}

        {!loadingDetail && member && (
          <article className={styles.card} data-member-card={member.memberKey} aria-label="Member card">
            <div className={styles.cardHeader}>
              <div className={styles.cardIdentity}>
                <h2 className={styles.cardName}>
                  {member.shortscout.signInOnly
                    ? (member.displayName ?? "ShortScout member")
                    : memberLabel(member)}
                </h2>
                {member.shortscout.signInOnly ? (
                  <div className={styles.identityGrid}>
                    <span className={styles.identityItem}>
                      <span className={`${styles.pill} ${styles.pillInfo}`}>Signs in with ShortScout</span>
                    </span>
                    <span className={styles.identityItem}>
                      <strong>Chat name:</strong> {member.displayName ?? "No chat profile yet"}
                    </span>
                    <span className={styles.identityItem} data-first-signed-in="true">
                      <strong>First signed in:</strong> {formatCentralDateTime(member.joinedAt)}
                    </span>
                  </div>
                ) : (
                  <div className={styles.identityGrid}>
                    <span className={styles.identityItem}>
                      <strong>Email:</strong> {member.email ?? "None on file"}
                    </span>
                    <span className={styles.identityItem}>
                      <strong>Chat name:</strong> {member.displayName ?? "No chat profile yet"}
                    </span>
                    <span className={styles.identityItem}>
                      <strong>Joined:</strong> {formatDay(member.joinedAt)}
                    </span>
                    <span className={styles.identityItem}>
                      <strong>Sign-in:</strong>{" "}
                      {member.signInMethods.length
                        ? member.signInMethods.map((m) => m.label).join(", ")
                        : "None yet"}
                    </span>
                  </div>
                )}
              </div>

              <div className={styles.cardHeaderActions}>
                {!member.shortscout.signInOnly && member.welcome && (
                  <>
                    {(() => {
                      const w = welcomeSummary(member.welcome);
                      const toneClass =
                        w.tone === "ok"
                          ? styles.pillOk
                          : w.tone === "danger"
                            ? styles.pillDanger
                            : styles.pillMuted;
                      return (
                        <span
                          className={`${styles.pill} ${toneClass}`}
                          data-welcome={member.welcome.status ?? "none"}
                        >
                          {w.text}
                        </span>
                      );
                    })()}
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={busy}
                      onClick={askResendWelcome}
                    >
                      Resend welcome
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => {
                    setSelectedKey(null);
                    setMember(null);
                  }}
                >
                  Close card
                </button>
              </div>
            </div>

            {member.isBot && (
              <div className={styles.botBanner} role="note">
                This is a bot account. Its access cannot be changed from this page.
              </div>
            )}

            {member.shortscout.signInOnly ? (
              <>
                {/* ShortScout details for a ShortScout sign-in member */}
                <section className={styles.section} aria-label="ShortScout">
                  <h3 className={styles.sectionTitle}>ShortScout</h3>
                  <div className={styles.shortscoutRow}>
                    <span
                      className={`${styles.pill} ${
                        member.shortscout.status === "mastermind"
                          ? styles.pillOk
                          : member.shortscout.status === "paid"
                            ? styles.pillInfo
                            : styles.pillMuted
                      }`}
                      data-shortscout-level="true"
                    >
                      {member.shortscout.label}
                    </span>
                    <span className={styles.mutedText}>{member.shortscout.note}</span>
                  </div>
                  {member.shortscout.userId && (
                    <div className={styles.shortscoutIdBlock} data-shortscout-id-block="true">
                      <span className={styles.shortscoutIdLabel}>ShortScout user ID</span>
                      <div className={styles.shortscoutIdRow}>
                        <code className={styles.shortscoutIdCode} data-shortscout-user-id="true">
                          {member.shortscout.userId}
                        </code>
                        <button
                          type="button"
                          className={`${styles.secondaryBtn} ${styles.copyBtn}`}
                          data-copy-shortscout-id="true"
                          aria-label="Copy ShortScout user ID"
                          onClick={() => void copyShortScoutId(member.shortscout.userId!)}
                        >
                          {copiedShortScoutId ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  )}
                  <p className={styles.shortscoutNoEmailNote} data-shortscout-no-email-note="true">
                    The chat has no email for this member. Look up this ID in ShortScout to see who it is.
                  </p>
                </section>

                {/* Rooms they can open right now */}
                <section className={styles.section} aria-label="Rooms they can open right now">
                  <h3 className={styles.sectionTitle}>Rooms they can open right now</h3>
                  {!member.hasChatProfile && (
                    <p className={styles.mutedText} data-no-chat-profile="true">
                      {member.roomGroups.length > 0
                        ? "No Rob Booker Chat profile yet. Once they sign in, these rooms will open for them:"
                        : "No Rob Booker Chat profile yet, and no rooms open right now."}
                    </p>
                  )}
                  {member.roomGroups.length === 0 ? (
                    member.hasChatProfile && <p className={styles.mutedText}>No rooms open right now.</p>
                  ) : (
                    <div className={styles.roomGroups} data-rooms-list="true">
                      {member.roomGroups.map((group) => (
                        <div key={group.label} className={styles.roomGroup}>
                          <h4 className={styles.roomGroupTitle}>{group.label}</h4>
                          <ul className={styles.roomList}>
                            {group.rooms.map((room) => (
                              <li key={room.slug} className={styles.roomTag} data-room-slug={room.slug}>
                                {room.name}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <p className={styles.mutedText} data-shortscout-unavailable-note="true">
                  Tags, giving access by hand, purchases, and welcome emails require a Rob Booker account or email on
                  file and are not available for ShortScout sign-in members.
                </p>
              </>
            ) : (
              <>
                <section className={styles.section} aria-label="Products">
                  <h3 className={styles.sectionTitle}>Products</h3>
                  <div className={styles.tagList}>
                    {member.products.map(item => <span key={item.key} className={styles.tagChip}>{item.label}</span>)}
                    {!member.products.length && <span>No products on file.</span>}
                  </div>
                  {member.productEmail && !member.isBot && <>
                    <p className={styles.mutedText}>Product tags do not open rooms or send email. Active access can also show a product here.</p>
                    <div className={styles.inlineForm}>
                      {TAG_PRODUCTS.map(key => {
                        const remove = member.products.some(item => item.key === key && item.tagged);
                        return <button type="button" key={key} className={styles.secondaryBtn} disabled={busy}
                          onClick={() => askProduct(member.productEmail!, key, remove)}>
                          {remove ? "Remove" : "Add"} {PRODUCT_LABELS[key]} tag
                        </button>;
                      })}
                    </div>
                  </>}
                </section>
                {/* 1. Tags */}
                <section className={styles.section} aria-label="Tags">
                  <h3 className={styles.sectionTitle}>Tags</h3>
                  {member.canEditTags && <p className={styles.mutedText}>Boardroom cohort tags here control room access.</p>}
                  {member.tags.length === 0 ? (
                    <p className={styles.mutedText}>No tags yet.</p>
                  ) : (
                    <div className={styles.tagList}>
                      {member.tags.map((tag) => (
                        <span key={tag} className={styles.tagChip} data-member-tag={tag}>
                          <span>{tag}</span>
                          {member.canEditTags && (
                            <button
                              type="button"
                              className={styles.tagRemoveBtn}
                              aria-label={`Remove tag ${tag}`}
                              disabled={busy}
                              onClick={() => askRemoveTag(tag)}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}

                  {member.canEditTags ? (
                    availableTags.length > 0 ? (
                      <form
                        className={styles.inlineForm}
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (selectedTag) askAddTag(selectedTag);
                        }}
                      >
                        <select
                          className={styles.field}
                          aria-label="Choose a tag to add"
                          value={selectedTag}
                          onChange={(e) => setSelectedTag(e.target.value)}
                        >
                          {availableTags.map((tag) => (
                            <option key={tag} value={tag}>
                              {tag}
                            </option>
                          ))}
                        </select>
                        <button
                          type="submit"
                          className={styles.primaryBtn}
                          disabled={busy || !selectedTag}
                        >
                          Add tag
                        </button>
                      </form>
                    ) : (
                      <p className={styles.mutedText}>This member already has all available tags.</p>
                    )
                  ) : (
                    !member.isBot && (
                      <p className={styles.mutedText}>
                        Tags are only available for members with a Rob Booker account.
                      </p>
                    )
                  )}
                </section>

                {/* 2. Access granted */}
                <section className={styles.section} aria-label="Access granted">
                  <h3 className={styles.sectionTitle}>Access granted</h3>
                  {member.access.length === 0 ? (
                    <p className={styles.mutedText}>No added or purchased access yet.</p>
                  ) : (
                    <ul className={styles.accessList}>
                      {member.access.map((row) => (
                        <li key={row.id} className={styles.accessRow} data-access-key={row.key}>
                          <div className={styles.accessInfo}>
                            <div className={styles.accessHeader}>
                              <span className={styles.accessName}>{row.label}</span>
                              <span
                                className={`${styles.pill} ${
                                  row.active ? styles.pillOk : row.removed ? styles.pillDanger : styles.pillMuted
                                }`}
                              >
                                {row.stateLabel}
                              </span>
                            </div>
                            <p className={styles.accessDetail}>
                              {row.sourceLabel}
                              {row.source === "admin" && row.grantedByLabel
                                ? ` · by ${row.grantedByLabel}${row.grantedAt ? ` on ${formatDay(row.grantedAt)}` : ""}`
                                : ""}
                              {row.endsAt ? ` · Ends ${formatDay(row.endsAt)}` : ""}
                            </p>
                            {row.note && <p className={styles.accessDetail}>Note: {row.note}</p>}
                          </div>
                          {row.canRemove && (
                            <button
                              type="button"
                              className={styles.dangerBtn}
                              aria-label={`Remove ${row.label} access`}
                              disabled={busy}
                              onClick={() => askRemoveAccess(row)}
                            >
                              Remove
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {member.canGrantAccess && member.email && (
                    <form
                      className={styles.grantBox}
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!grantForm.key || !member.email) return;
                        if (grantForm.key === SS_MASTERMIND_KEY && !isFutureDateInput(grantForm.endsAt)) {
                          setError("Pick a future end date for SS Mastermind rooms.");
                          return;
                        }
                        const cardKey = member.memberKey;
                        askGiveAccess(
                          member.email,
                          memberLabel(member),
                          grantForm.key,
                          grantForm.endsAt,
                          grantForm.note,
                          async () => {
                            setGrantForm((prev) => ({
                              ...prev,
                              endsAt: prev.key === SS_MASTERMIND_KEY ? dateInputDaysFromToday(30) : "",
                              note: "",
                            }));
                            await loadMemberDetail(cardKey, { silent: true });
                          },
                        );
                      }}
                    >
                      <p className={styles.grantBoxTitle}>Give access</p>
                      <div className={styles.inlineForm}>
                        <select
                          className={styles.field}
                          aria-label="Choose access to give"
                          value={grantForm.key}
                          onChange={(e) => {
                            const nextKey = e.target.value;
                            setGrantForm((prev) => ({
                              ...prev,
                              key: nextKey,
                              endsAt:
                                nextKey === SS_MASTERMIND_KEY
                                  ? dateInputDaysFromToday(30)
                                  : prev.key === SS_MASTERMIND_KEY
                                    ? ""
                                    : prev.endsAt,
                            }));
                          }}
                        >
                          {accessOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <label className={styles.dateLabel}>
                          <span>{grantForm.key === SS_MASTERMIND_KEY ? "Ends (required)" : "Ends (optional)"}</span>
                          <input
                            className={styles.field}
                            type="date"
                            required={grantForm.key === SS_MASTERMIND_KEY}
                            min={grantForm.key === SS_MASTERMIND_KEY ? dateInputDaysFromToday(1) : undefined}
                            value={grantForm.endsAt}
                            onChange={(e) => setGrantForm((prev) => ({ ...prev, endsAt: e.target.value }))}
                          />
                        </label>
                        <input
                          className={`${styles.field} ${styles.fieldGrow}`}
                          type="text"
                          aria-label="Access note (optional)"
                          placeholder="Note (optional)"
                          value={grantForm.note}
                          onChange={(e) => setGrantForm((prev) => ({ ...prev, note: e.target.value }))}
                        />
                        <button
                          type="submit"
                          className={styles.primaryBtn}
                          disabled={
                            busy ||
                            !grantForm.key ||
                            (grantForm.key === SS_MASTERMIND_KEY && !isFutureDateInput(grantForm.endsAt))
                          }
                        >
                          Give access
                        </button>
                      </div>
                      {grantForm.key === SS_MASTERMIND_KEY && (
                        <p className={styles.grantHint} data-ss-mastermind-note="true">
                          {SS_MASTERMIND_NOTE}
                        </p>
                      )}
                    </form>
                  )}
                </section>

                {/* 3. ShortScout */}
                <section className={styles.section} aria-label="ShortScout">
                  <h3 className={styles.sectionTitle}>ShortScout</h3>
                  <div className={styles.shortscoutRow}>
                    {member.shortscout.status === "not_linked" || member.shortscout.status === "none" ? (
                      <p className={styles.shortscoutText}>{member.shortscout.label}</p>
                    ) : (
                      <span
                        className={`${styles.pill} ${
                          member.shortscout.status === "mastermind"
                            ? styles.pillOk
                            : member.shortscout.status === "paid"
                              ? styles.pillInfo
                              : styles.pillMuted
                        }`}
                      >
                        {member.shortscout.label}
                      </span>
                    )}
                    <span className={styles.mutedText}>{member.shortscout.note}</span>
                  </div>
                  {member.shortscout.userId && (
                    <div className={styles.shortscoutIdBlock} data-shortscout-id-block="true">
                      <span className={styles.shortscoutIdLabel}>ShortScout user ID</span>
                      <div className={styles.shortscoutIdRow}>
                        <code className={styles.shortscoutIdCode} data-shortscout-user-id="true">
                          {member.shortscout.userId}
                        </code>
                        <button
                          type="button"
                          className={`${styles.secondaryBtn} ${styles.copyBtn}`}
                          data-copy-shortscout-id="true"
                          aria-label="Copy ShortScout user ID"
                          onClick={() => void copyShortScoutId(member.shortscout.userId!)}
                        >
                          {copiedShortScoutId ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                {/* 4. Rooms they can open right now */}
                <section className={styles.section} aria-label="Rooms they can open right now">
                  <h3 className={styles.sectionTitle}>Rooms they can open right now</h3>
                  {!member.hasChatProfile && (
                    <p className={styles.mutedText} data-no-chat-profile="true">
                      {member.roomGroups.length > 0
                        ? "No Rob Booker Chat profile yet. Once they sign in, these rooms will open for them:"
                        : "No Rob Booker Chat profile yet, and no rooms open right now."}
                    </p>
                  )}
                  {member.roomGroups.length === 0 ? (
                    member.hasChatProfile && <p className={styles.mutedText}>No rooms open right now.</p>
                  ) : (
                    <div className={styles.roomGroups} data-rooms-list="true">
                      {member.roomGroups.map((group) => (
                        <div key={group.label} className={styles.roomGroup}>
                          <h4 className={styles.roomGroupTitle}>{group.label}</h4>
                          <ul className={styles.roomList}>
                            {group.rooms.map((room) => (
                              <li key={room.slug} className={styles.roomTag} data-room-slug={room.slug}>
                                {room.name}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 5. Purchases (folded closed by default) */}
                <section className={styles.section} aria-label="Purchases">
                  <details className={styles.disclosure}>
                    <summary className={styles.disclosureSummary}>
                      <span>Purchases ({member.purchases.length})</span>
                      <span aria-hidden="true">▾</span>
                    </summary>
                    <div className={styles.disclosureBody}>
                      {member.purchases.length === 0 ? (
                        <p className={styles.mutedText} style={{ marginTop: 12 }}>
                          No purchases on file.
                        </p>
                      ) : (
                        <ul className={styles.purchaseList}>
                          {member.purchases.map((p) => (
                            <li key={p.id} className={styles.purchaseRow}>
                              <div className={styles.purchaseTop}>
                                <span>
                                  {p.productLabel}
                                  {p.livemode ? "" : " (test)"}
                                </span>
                                <span>
                                  {formatMoney(p.amount, p.currency)}
                                  {p.kind === "subscription" ? "/period" : ""}
                                </span>
                              </div>
                              <div className={styles.purchaseMeta}>
                                Status: {p.status}
                                {p.refunded
                                  ? " · refunded"
                                  : p.refundedAmount
                                    ? ` · ${formatMoney(p.refundedAmount, p.currency)} refunded`
                                    : ""}
                                {p.cancelAtPeriodEnd && !p.canceled ? " · cancels at period end" : ""}
                                {p.dispute ? (
                                  <strong data-purchase-dispute={p.dispute.label}>{p.dispute.label === "inquiry" ? " · Bank inquiry (access kept)" : ` · Disputed (${p.dispute.label})`}</strong>
                                ) : null}
                                {p.currentPeriodEnd ? ` · Renews/ends ${formatDay(p.currentPeriodEnd)}` : ""}
                                {` · Bought ${formatDay(p.createdAt)}`}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </details>
                </section>

                {/* 6. History */}
                <section className={styles.section} aria-label="History">
                  <h3 className={styles.sectionTitle}>History</h3>
                  {member.history.length === 0 ? (
                    <p className={styles.mutedText}>No changes recorded yet.</p>
                  ) : (
                    <ul className={styles.historyList} data-history-list="true">
                      {member.history.map((entry) => (
                        <li key={entry.id} className={styles.historyRow}>
                          <div className={styles.historyTop}>
                            <span className={styles.historyAction}>{entry.description}</span>
                            <span className={styles.historyWhen}>{formatDateTime(entry.createdAt)}</span>
                          </div>
                          <span className={styles.historyMeta}>
                            By {entry.actorLabel}
                            {entry.note ? ` · Note: ${entry.note}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </article>
        )}
      </div>

      {confirmReq && (
        <div
          className={styles.modalBackdrop}
          onClick={() => {
            if (!busy) setConfirmReq(null);
          }}
        >
          <div
            className={styles.modalDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mm-confirm-title"
            aria-describedby="mm-confirm-desc"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="mm-confirm-title" className={styles.modalTitle}>
              {confirmReq.title}
            </h2>
            <p id="mm-confirm-desc" className={styles.modalMessage}>
              {confirmReq.message}
            </p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={busy}
                onClick={() => setConfirmReq(null)}
              >
                Cancel
              </button>
              <button
                ref={confirmBtnRef}
                type="button"
                className={confirmReq.danger ? styles.dangerBtn : styles.primaryBtn}
                disabled={busy}
                onClick={() => void runConfirmed()}
              >
                {busy ? "Saving…" : confirmReq.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
