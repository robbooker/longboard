// #619 Member city and time zone: pure validation, time zone formatting/grouping, rate limit,
// and the balloons-view saved-place decision. Safe for both client and server code.
import { clockZone } from "./gainerBalloons/clock";

export const PLACE_ID_MAX = 80;
export const PLACE_NAME_MAX = 80;
export const TIME_ZONE_MAX = 64;

const PLACE_ID_RE = /^[a-z]{2}:[a-z0-9 ]+$/;
const TIME_ZONE_SHAPE_RE = /^(UTC|[A-Za-z][A-Za-z0-9_+-]*\/[A-Za-z0-9_+/-]+)$/;

let supportedZoneListCache: readonly string[] | null = null;

/** All IANA time zone names listed by this runtime (used for populating the settings <select>). */
export function allTimeZones(): readonly string[] {
  if (supportedZoneListCache) return supportedZoneListCache;
  const set = new Set<string>(["UTC"]);
  try {
    if (typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function") {
      for (const zone of Intl.supportedValuesOf("timeZone")) {
        if (zone.length <= TIME_ZONE_MAX && TIME_ZONE_SHAPE_RE.test(zone)) set.add(zone);
      }
    }
  } catch {
    // Fallback list still contains UTC; common US zones are added separately when valid.
  }
  supportedZoneListCache = [...set].sort();
  return supportedZoneListCache;
}

/** Validates a place id from the site's U.S. places list (shape + length only; server checks existence). */
export function validPlaceId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length < 4 || value.length > PLACE_ID_MAX) return null;
  return PLACE_ID_RE.test(value) ? value : null;
}

/** Validates a stored place display label ("Austin, TX"). */
export function validPlaceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > PLACE_NAME_MAX) return null;
  return trimmed;
}

/**
 * Pure shape and length check for an IANA time zone name (engine-independent).
 * Used in `validChatMember` and settings state so a zone saved in one browser never invalidates
 * the member object or gets erased in another engine.
 */
export function validTimeZoneShape(zone: unknown): string | null {
  if (typeof zone !== "string" || zone.length < 1 || zone.length > TIME_ZONE_MAX) return null;
  return TIME_ZONE_SHAPE_RE.test(zone) ? zone : null;
}

const validatedZones = new Map<string, boolean>();

/**
 * Validates an IANA time zone name by shape regex + `Intl.DateTimeFormat` acceptance.
 * Does NOT require membership in `Intl.supportedValuesOf`, so aliases and modern canonical names
 * (such as `Asia/Kolkata`, `Asia/Calcutta`, `Europe/Kyiv`, `America/Indiana/Indianapolis`) work
 * consistently across Node, Chrome, Safari, and Firefox.
 */
export function validTimeZone(zone: unknown): string | null {
  const shaped = validTimeZoneShape(zone);
  if (!shaped) return null;
  const cached = validatedZones.get(shaped);
  if (cached !== undefined) return cached ? shaped : null;
  let ok = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: shaped });
    ok = true;
  } catch {
    ok = false;
  }
  if (validatedZones.size > 500) validatedZones.clear();
  validatedZones.set(shaped, ok);
  return ok ? shaped : null;
}

const shortNameFormatters = new Map<string, Intl.DateTimeFormat>();

/** Short time zone label for display (e.g. "EST", "CDT", "PST", "GMT", "UTC"). */
export function shortTimeZoneName(timeZone: string, date: Date = new Date()): string {
  try {
    let fmt = shortNameFormatters.get(timeZone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" });
      if (shortNameFormatters.size > 200) shortNameFormatters.clear();
      shortNameFormatters.set(timeZone, fmt);
    }
    const label = fmt.formatToParts(date).find((part) => part.type === "timeZoneName")?.value?.trim();
    if (label) return label;
  } catch {
    // Fall through to raw zone name.
  }
  return timeZone;
}

/** This browser's own IANA time zone, when valid. */
export function detectBrowserTimeZone(): string | null {
  try {
    return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return null;
  }
}

export type MemberLocationValue = {
  place: { id: string; name: string } | null;
  timeZone: string | null;
  showCity: boolean;
};

export type ParsedLocationInput =
  | { ok: true; placeId: string | null; timeZone: string | null; showCity: boolean }
  | { ok: false; error: string };

/**
 * Validates the client payload for saving member location and time zone.
 * Note: server still verifies `placeId` against the server places list and takes the canonical name from there.
 */
export function parseLocationPayload(body: unknown): ParsedLocationInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Invalid location settings." };
  }
  const raw = body as { action?: unknown; place?: unknown; timeZone?: unknown; showCity?: unknown };
  if (raw.action === "clear") {
    return { ok: true, placeId: null, timeZone: null, showCity: false };
  }

  let placeId: string | null = null;
  if (raw.place !== null && raw.place !== undefined) {
    if (typeof raw.place !== "object" || Array.isArray(raw.place)) {
      return { ok: false, error: "Please choose a city from the list." };
    }
    const id = validPlaceId((raw.place as { id?: unknown }).id);
    if (!id) {
      return { ok: false, error: "Please choose a city from the list." };
    }
    placeId = id;
  }

  let timeZone: string | null = null;
  if (raw.timeZone !== null && raw.timeZone !== undefined && raw.timeZone !== "") {
    const valid = validTimeZone(raw.timeZone);
    if (!valid) {
      return { ok: false, error: "Please choose a valid time zone." };
    }
    timeZone = valid;
  }

  let showCity = false;
  if (raw.showCity !== undefined) {
    if (typeof raw.showCity !== "boolean") {
      return { ok: false, error: "Invalid city visibility setting." };
    }
    showCity = raw.showCity;
  }

  if (!placeId) showCity = false;
  return { ok: true, placeId, timeZone, showCity };
}

// ---- Grouped time zone options for Profile settings ----

const COMMON_US_ZONES: readonly { zone: string; label: string }[] = [
  { zone: "America/New_York", label: "Eastern — New York" },
  { zone: "America/Chicago", label: "Central — Chicago" },
  { zone: "America/Denver", label: "Mountain — Denver" },
  { zone: "America/Phoenix", label: "Arizona — Phoenix" },
  { zone: "America/Los_Angeles", label: "Pacific — Los Angeles" },
  { zone: "America/Anchorage", label: "Alaska — Anchorage" },
  { zone: "Pacific/Honolulu", label: "Hawaii — Honolulu" },
  { zone: "America/Puerto_Rico", label: "Atlantic — Puerto Rico" },
];

const COMMON_US_LABELS = new Map(COMMON_US_ZONES.map((z) => [z.zone, z.label]));

export type TimeZoneOption = { value: string; label: string };
export type TimeZoneOptionGroup = { label: string; options: TimeZoneOption[] };

function formatZoneOptionLabel(zone: string, now: Date): string {
  const short = shortTimeZoneName(zone, now);
  const common = COMMON_US_LABELS.get(zone);
  if (common) return short && short !== zone ? `${common} (${short})` : common;
  if (zone === "UTC") return "UTC";
  const pretty = zone.replace(/_/g, " ").replace(/\//g, " / ");
  return short && short !== zone ? `${pretty} (${short})` : pretty;
}

/**
 * Grouped IANA time zones for the Profile settings <select>:
 * 1. "This device" (when browserZone is valid)
 * 2. "United States" (common US zones)
 * 3. Regional IANA groups sorted alphabetically (deduplicated so each value appears once).
 * Always includes `selectedZone` (when well-shaped) even if this browser does not list it,
 * so Save never erases a zone saved in another browser.
 */
export function buildTimeZoneOptionGroups(
  browserZone?: string | null,
  selectedZone?: string | null,
  now: Date = new Date(),
): TimeZoneOptionGroup[] {
  const seen = new Set<string>();
  const groups: TimeZoneOptionGroup[] = [];

  const validBrowser = browserZone ? validTimeZone(browserZone) : null;
  if (validBrowser) {
    seen.add(validBrowser);
    groups.push({
      label: "This device",
      options: [{ value: validBrowser, label: formatZoneOptionLabel(validBrowser, now) }],
    });
  }

  const usOptions: TimeZoneOption[] = [];
  for (const item of COMMON_US_ZONES) {
    if (seen.has(item.zone) || !validTimeZone(item.zone)) continue;
    seen.add(item.zone);
    usOptions.push({ value: item.zone, label: formatZoneOptionLabel(item.zone, now) });
  }
  if (usOptions.length) {
    groups.push({ label: "United States", options: usOptions });
  }

  const byRegion = new Map<string, TimeZoneOption[]>();
  const zones = [...allTimeZones()];
  const shapedSelected = selectedZone ? validTimeZoneShape(selectedZone) : null;
  if (shapedSelected && !zones.includes(shapedSelected)) zones.push(shapedSelected);

  for (const zone of zones) {
    if (seen.has(zone)) continue;
    seen.add(zone);
    const slash = zone.indexOf("/");
    const region = slash > 0 ? zone.slice(0, slash) : "Other";
    const list = byRegion.get(region) ?? [];
    list.push({ value: zone, label: formatZoneOptionLabel(zone, now) });
    byRegion.set(region, list);
  }

  const regions = [...byRegion.keys()].sort((a, b) => {
    if (a === "Other") return 1;
    if (b === "Other") return -1;
    return a.localeCompare(b, "en");
  });
  for (const region of regions) {
    const options = byRegion.get(region)!;
    options.sort((a, b) => a.label.localeCompare(b.label, "en"));
    groups.push({ label: region, options });
  }

  return groups;
}

// ---- Per-member rate limit for public_city lookups (same style as placeSearchAllowed) ----

export const PUBLIC_CITY_LIMIT = 60;
export const PUBLIC_CITY_WINDOW_MS = 60_000;
const publicCityAsked = new Map<string, number[]>();

/** True when this member may look up another member's public city now (and counts the lookup). */
export function publicCityAllowed(memberKey: string, now = Date.now()): boolean {
  const recent = (publicCityAsked.get(memberKey) ?? []).filter((at) => now - at < PUBLIC_CITY_WINDOW_MS);
  if (recent.length >= PUBLIC_CITY_LIMIT) {
    publicCityAsked.set(memberKey, recent);
    return false;
  }
  recent.push(now);
  publicCityAsked.set(memberKey, recent);
  if (publicCityAsked.size > 20_000) {
    for (const [key, times] of publicCityAsked) {
      if (!times.some((at) => now - at < PUBLIC_CITY_WINDOW_MS)) publicCityAsked.delete(key);
    }
  }
  return true;
}

/** For tests. */
export function resetPublicCityLimit() {
  publicCityAsked.clear();
}

// ---- Balloons view: pure decision for which place to use ----

export type DeviceWeatherChoice = {
  local?: boolean;
  place?: { id: string; name: string; zone?: string } | null;
};

export type ProfileSavedPlace = {
  id: string;
  name: string;
};

export type ResolvedBalloonsPlace =
  | { kind: "local" }
  | { kind: "device-place"; place: { id: string; name: string; zone?: string } }
  | { kind: "profile-place"; place: { id: string; name: string } }
  | { kind: "default" };

/**
 * Decides which place the Gainer Balloons view uses for weather and clock:
 *  1. An explicit choice on this device ("local" or a typed place) always wins on this device.
 *  2. Otherwise, when the member has a saved city on their profile (other than New York, NY),
 *     use that saved city; its clock zone comes from its weather reading (never from the member's
 *     separate saved time_zone preference, which may differ from the city).
 *  3. Otherwise, New York (default), unchanged from before.
 */
export function resolveBalloonsPlace(
  device: DeviceWeatherChoice,
  profile: ProfileSavedPlace | null | undefined,
): ResolvedBalloonsPlace {
  if (device.local === true) return { kind: "local" };
  if (device.place && device.place.id && device.place.name) {
    const zone = clockZone(device.place.zone);
    return {
      kind: "device-place",
      place: zone
        ? { id: device.place.id, name: device.place.name, zone }
        : { id: device.place.id, name: device.place.name },
    };
  }
  if (profile && validPlaceId(profile.id) && validPlaceName(profile.name)) {
    if (profile.id === "ny:new york") return { kind: "default" };
    return {
      kind: "profile-place",
      place: { id: profile.id, name: profile.name.trim() },
    };
  }
  return { kind: "default" };
}
