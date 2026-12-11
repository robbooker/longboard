"use client";
// #619: the "Location and time" section of Profile settings. Loaded only when the dialog opens.
// City searches and saves travel in POST request bodies only, never in a URL or query string.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { ChatMember } from "@/lib/chatDirectMessages";
import {
  buildTimeZoneOptionGroups,
  detectBrowserTimeZone,
  validTimeZoneShape,
  type MemberLocationValue,
} from "@/lib/chatMemberLocation";
import { validChatMember } from "@/lib/chatMemberName";
import styles from "./ChatLocationSettings.module.css";

type PlaceResult = { id: string; name: string; label: string };

function locationFromMember(member: ChatMember): MemberLocationValue {
  const place =
    member.place_id && member.place_name ? { id: member.place_id, name: member.place_name } : null;
  const timeZone = validTimeZoneShape(member.time_zone);
  const showCity = Boolean(place && member.show_city);
  return { place, timeZone, showCity };
}

export default function ChatLocationSettings({
  accountId,
  member,
  onMember,
}: {
  accountId: string;
  member: ChatMember;
  onMember: (update: { accountId: string; member: ChatMember }) => void;
}) {
  const initial = locationFromMember(member);
  const [place, setPlace] = useState<{ id: string; name: string } | null>(initial.place);
  const [timeZone, setTimeZone] = useState<string>(initial.timeZone ?? "");
  const [showCity, setShowCity] = useState<boolean>(initial.showCity);
  const [savedState, setSavedState] = useState<MemberLocationValue>(initial);
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<{ text: string; places: PlaceResult[] | null } | null>(
    null,
  );
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const dirtyRef = useRef(false);
  const saveController = useRef<AbortController | null>(null);
  const headingId = useId();
  const cityInputId = useId();
  const tzSelectId = useId();
  const showCityId = useId();
  const showCityHintId = useId();

  const browserZone = useMemo(() => detectBrowserTimeZone(), []);
  const zoneGroups = useMemo(
    () => buildTimeZoneOptionGroups(browserZone, timeZone || null),
    [browserZone, timeZone],
  );

  // Read fresh values once when opened so changes saved on another device show immediately.
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/chat/member/location", { cache: "no-store", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { place?: unknown; timeZone?: unknown; showCity?: unknown } | null) => {
        if (controller.signal.aborted || !data || dirtyRef.current) return;
        const nextPlace =
          data.place &&
          typeof data.place === "object" &&
          typeof (data.place as { id?: unknown }).id === "string" &&
          typeof (data.place as { name?: unknown }).name === "string"
            ? { id: (data.place as { id: string }).id, name: (data.place as { name: string }).name }
            : null;
        const nextTz = validTimeZoneShape(data.timeZone) ?? null;
        const nextShow = Boolean(nextPlace && data.showCity === true);
        const loaded: MemberLocationValue = { place: nextPlace, timeZone: nextTz, showCity: nextShow };
        setPlace(loaded.place);
        setTimeZone(loaded.timeZone ?? "");
        setShowCity(loaded.showCity);
        setSavedState(loaded);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [accountId, member.id]);

  useEffect(() => () => saveController.current?.abort(), []);

  // Debounced place search using the site's own U.S. places list (POST body only).
  const trimmedQuery = query.trim();
  useEffect(() => {
    if (trimmedQuery.length < 2) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      fetch("/api/chat/member/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", q: trimmedQuery }),
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) return null;
          const data = (await res.json()) as { places?: unknown };
          if (!Array.isArray(data.places)) return null;
          return data.places.filter(
            (p): p is PlaceResult =>
              Boolean(p) &&
              typeof p === "object" &&
              typeof (p as PlaceResult).id === "string" &&
              typeof (p as PlaceResult).label === "string",
          );
        })
        .then((places) => {
          if (!controller.signal.aborted) {
            setSearchResult({ text: trimmedQuery, places });
            setSearching(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearchResult({ text: trimmedQuery, places: null });
            setSearching(false);
          }
        });
    }, 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery]);

  const currentMatches =
    searchResult && searchResult.text === trimmedQuery && trimmedQuery.length >= 2 ? searchResult : null;

  function pickPlace(match: PlaceResult) {
    dirtyRef.current = true;
    setPlace({ id: match.id, name: match.label });
    setQuery("");
    setSearchResult(null);
    setError("");
    setMessage("");
  }

  function clearCity() {
    dirtyRef.current = true;
    setPlace(null);
    setShowCity(false);
    setQuery("");
    setSearchResult(null);
    setError("");
    setMessage("");
  }

  async function persist(next: MemberLocationValue, action: "save" | "clear" = "save") {
    if (busy) return;
    saveController.current?.abort();
    const controller = new AbortController();
    saveController.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/chat/member/location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "clear"
            ? { action: "clear" }
            : {
                place: next.place ? { id: next.place.id, name: next.place.name } : null,
                timeZone: next.timeZone,
                showCity: Boolean(next.place && next.showCity),
              },
        ),
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!response.ok) {
        throw new Error(
          typeof data.error === "string" && data.error.length < 200
            ? data.error
            : "Your location settings could not be saved. Please try again.",
        );
      }
      const saved: MemberLocationValue = {
        place:
          data.place && typeof data.place.id === "string" && typeof data.place.name === "string"
            ? { id: data.place.id, name: data.place.name }
            : null,
        timeZone: validTimeZoneShape(data.timeZone) ?? null,
        showCity: Boolean(data.place && data.showCity === true),
      };
      dirtyRef.current = false;
      setPlace(saved.place);
      setTimeZone(saved.timeZone ?? "");
      setShowCity(saved.showCity);
      setSavedState(saved);
      if (data.accountId === accountId && validChatMember(data.member) && data.member.id === member.id) {
        onMember({ accountId: data.accountId, member: data.member });
      }
      setMessage(
        action === "clear" || (!saved.place && !saved.timeZone)
          ? "Your location and time settings were cleared."
          : "Your location and time settings were saved.",
      );
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          failure instanceof Error
            ? failure.message
            : "Your location settings could not be saved. Please try again.",
        );
      }
    } finally {
      if (saveController.current === controller) setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void persist({
      place,
      timeZone: timeZone || null,
      showCity: Boolean(place && showCity),
    });
  }

  const hasSavedAnything = Boolean(savedState.place || savedState.timeZone || savedState.showCity);
  const hasUnsavedChanges =
    (place?.id ?? null) !== (savedState.place?.id ?? null) ||
    (timeZone || null) !== savedState.timeZone ||
    Boolean(place && showCity) !== savedState.showCity;

  return (
    <section className={styles.section} aria-labelledby={headingId} data-chat-location-settings="">
      <h3 id={headingId} className={styles.heading}>
        Location and time
      </h3>
      <form className={styles.form} onSubmit={handleSubmit}>
        <div className={styles.field}>
          <label htmlFor={cityInputId} className={styles.label}>
            City
          </label>
          {place && (
            <div className={styles.chosen} data-chosen-city={place.id}>
              <span className={styles.chosenName}>{place.name}</span>
              <button
                type="button"
                className={styles.clearCity}
                disabled={busy}
                onClick={clearCity}
                aria-label={`Clear ${place.name}`}
              >
                Clear
              </button>
            </div>
          )}
          <div className={styles.searchWrap}>
            <input
              id={cityInputId}
              type="text"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setError("");
                setMessage("");
              }}
              placeholder={place ? "Search to change city…" : "Search U.S. cities…"}
              maxLength={60}
              autoComplete="off"
              disabled={busy}
              aria-label="Search U.S. cities"
            />
            {searching && trimmedQuery.length >= 2 && (
              <p className={styles.hint} role="status">
                Searching…
              </p>
            )}
            {!searching && currentMatches && currentMatches.places === null && (
              <p className={styles.hint} role="status">
                City search is unavailable right now. Please try again.
              </p>
            )}
            {!searching && currentMatches && currentMatches.places && currentMatches.places.length === 0 && (
              <p className={styles.hint} role="status">
                No matching U.S. cities found.
              </p>
            )}
            {currentMatches && currentMatches.places && currentMatches.places.length > 0 && (
              <ul className={styles.results} aria-label="Matching cities">
                {currentMatches.places.map((match) => (
                  <li key={match.id}>
                    <button
                      type="button"
                      className={styles.resultBtn}
                      disabled={busy}
                      onClick={() => pickPlace(match)}
                    >
                      {match.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className={styles.field}>
          <label htmlFor={tzSelectId} className={styles.label}>
            Time zone
          </label>
          <select
            id={tzSelectId}
            className={styles.select}
            value={timeZone}
            disabled={busy}
            onChange={(event) => {
              dirtyRef.current = true;
              setTimeZone(event.target.value);
              setError("");
              setMessage("");
            }}
          >
            <option value="">Automatic (this device)</option>
            {zoneGroups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        <div className={styles.field}>
          <div className={styles.switchRow}>
            <label
              htmlFor={showCityId}
              className={place ? styles.switchLabel : `${styles.switchLabel} ${styles.switchLabelDisabled}`}
            >
              Show my city on my profile
            </label>
            <button
              id={showCityId}
              type="button"
              role="switch"
              className={styles.switch}
              aria-checked={Boolean(place && showCity)}
              aria-describedby={showCityHintId}
              disabled={!place || busy}
              onClick={() => {
                dirtyRef.current = true;
                setShowCity((prev) => !prev);
                setError("");
                setMessage("");
              }}
            >
              <span className={styles.switchThumb} aria-hidden="true" />
            </button>
          </div>
          <p id={showCityHintId} className={styles.hint}>
            Only your city is shown. Your time zone stays private.
          </p>
        </div>

        <div className={styles.actions}>
          <button type="submit" className={styles.primary} disabled={busy || !hasUnsavedChanges}>
            {busy ? "Saving…" : "Save"}
          </button>
          {hasSavedAnything && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void persist({ place: null, timeZone: null, showCity: false }, "clear")}
            >
              Clear all
            </button>
          )}
        </div>
      </form>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
