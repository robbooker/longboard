export type ReportLink = {
  url: string;
  site: string;
};

export type ReportItem = {
  label: string;
  sub: string;
  firm: string;
  text: string;
  links: ReportLink[];
};

export type ReportSection = {
  id: string;
  title: string;
  items: ReportItem[];
};

export type ShortSellingReport = {
  dateKey: string;
  dateLabel: string;
  edition: string;
  headline: string;
  summary: string;
  /** False when the post had no headline line and one was built from its contents. */
  hasOwnHeadline: boolean;
  notes: string[];
  sections: ReportSection[];
  disclaimer: string;
};

export type RawReportMessage = {
  id?: string;
  author_label?: string | null;
  body: string;
  created_at: string;
};

export const SHORT_SELLING_NEWS_ROOM = "short-selling-news";
export const SHORT_SELLING_NEWS_AUTHOR = "Short Selling News";

export const REPORT_DISCLAIMER =
  "Not investment advice. Short Selling News sums up public research and news in our own words. Follow each link to read a firm's work on its own site.";

const KNOWN_SECTIONS: ReadonlyArray<{
  id: string;
  title: string;
  pattern: RegExp;
}> = [
  { id: "new", title: "New short reports", pattern: /^new\s+short\s+reports?\b/i },
  {
    id: "followups",
    title: "Follow-ups and company responses",
    pattern: /^follow[-\s]?ups?(?:\s*(?:&|and)\s*company\s+responses?)?\b/i,
  },
  {
    id: "rules",
    title: "Rules, borrow and market structure",
    pattern: /^(?:rules(?:,\s*borrow(?:\s*(?:&|and)\s*market\s+structure)?)?|borrow\s*(?:&|and)\s*market\s+structure|market\s+structure)\b/i,
  },
  {
    id: "exits",
    title: "Notable exits",
    pattern: /^(?:notable|executive)\s+exits?\b/i,
  },
  { id: "look", title: "Worth a look", pattern: /^worth\s+a\s+look\b/i },
];

const SITE_NAMES: Readonly<Record<string, string>> = {
  "x.com": "X",
  "twitter.com": "X",
  "mobile.twitter.com": "X",
  "thebearcave.substack.com": "The Bear Cave",
  "gmtresearch.com": "GMT Research",
  "viceroyresearch.org": "Viceroy Research",
  "ningiresearch.com": "NINGI Research",
  "tradezero.com": "TradeZero",
  "muddywatersresearch.com": "Muddy Waters Research",
  "gothamcityresearch.com": "Gotham City Research",
  "fuzzypandaresearch.com": "Fuzzy Panda Research",
  "scorpioncapital.com": "Scorpion Capital",
  "whitediamondresearch.com": "White Diamond Research",
  "sprucepointcap.com": "Spruce Point Capital",
  "capybararesearch.com": "Capybara Research",
  "hindenburgresearch.com": "Hindenburg Research",
  "culperresearch.com": "Culper Research",
  "kerrisdalecap.com": "Kerrisdale Capital",
  "kerrisdalecapital.com": "Kerrisdale Capital",
  "wolfpackresearch.com": "Wolfpack Research",
  "grizzlyreports.com": "Grizzly Research",
  "iceberg-research.com": "Iceberg Research",
  "bleeckerstreetresearch.com": "Bleecker Street Research",
  "jehoshaphatresearch.com": "Jehoshaphat Research",
  "blueorcacapital.com": "Blue Orca Capital",
  "bonitasresearch.com": "Bonitas Research",
  "citronresearch.com": "Citron Research",
  "hunterbrook.com": "Hunterbrook",
  "hntrbrk.com": "Hunterbrook",
  "jcapitalresearch.com": "J Capital Research",
  "marcusaureliusvalue.com": "Marcus Aurelius Value",
  "morpheus-research.com": "Morpheus Research",
  "morpheusresearch.com": "Morpheus Research",
  "wsj.com": "The Wall Street Journal",
  "reuters.com": "Reuters",
  "bloomberg.com": "Bloomberg",
  "sec.gov": "SEC",
};

const MONTH_EXPANSIONS: Readonly<Record<string, string>> = {
  jan: "January",
  january: "January",
  feb: "February",
  february: "February",
  mar: "March",
  march: "March",
  apr: "April",
  april: "April",
  may: "May",
  jun: "June",
  june: "June",
  jul: "July",
  july: "July",
  aug: "August",
  august: "August",
  sep: "September",
  sept: "September",
  september: "September",
  oct: "October",
  october: "October",
  nov: "November",
  november: "November",
  dec: "December",
  december: "December",
};

const NON_NAME_STARTERS = new Set([
  "A",
  "An",
  "The",
  "This",
  "That",
  "These",
  "Those",
  "There",
  "Here",
  "No",
  "Not",
  "All",
  "Some",
  "Many",
  "Most",
  "More",
  "New",
  "Other",
  "Another",
  "Several",
  "After",
  "Before",
  "During",
  "While",
  "When",
  "Where",
  "If",
  "In",
  "On",
  "At",
  "By",
  "For",
  "From",
  "With",
  "Without",
  "Under",
  "Over",
  "As",
  "It",
  "Its",
  "They",
  "Their",
  "We",
  "Our",
  "He",
  "She",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Also",
  "Plus",
  "Still",
  "Meanwhile",
  "However",
  "Despite",
  "Following",
  "According",
  "Per",
  "Today",
  "Yesterday",
  "Short",
  "Quiet",
]);

const EMOJI_RE = /[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]/gu;
const LEADING_EMOJI_RE = /^(?:[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D]|\s)+/u;
const TITLE_LINE_RE = /short\s+selling\s+news/i;
const SOURCE_TAG_RE =
  /\s*\[(?:X|Email|Web|Firm\s+site|Press|Substack)(?:\s*\+\s*(?:X|Email|Web|Firm\s+site|Press|Substack))*\]/gi;
const URL_TOKEN_RE = /\(\s*(https?:\/\/[^\s)]+)\s*\)|(https?:\/\/[^\s<>()]+)/gi;

function stripEmoji(value: string): string {
  return value.replace(EMOJI_RE, "").replace(/\s{2,}/g, " ").trim();
}

function hasLeadingEmoji(line: string): boolean {
  const trimmed = line.trimStart();
  if (!trimmed) return false;
  const first = trimmed.replace(LEADING_EMOJI_RE, "");
  return first.length < trimmed.length && first.length > 0;
}

function formatCentralDate(createdAt: string): { dateKey: string; dateLabel: string } {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return { dateKey: "1970-01-01", dateLabel: "Thursday, January 1, 1970" };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  const dateLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
  return { dateKey: `${year}-${month}-${day}`, dateLabel };
}

function isTitleLine(line: string): boolean {
  const cleaned = stripEmoji(line);
  return /^short\s+selling\s+news(?:\s*[—–\-:]|\s*$)/i.test(cleaned);
}

function parseEdition(titleLine: string | null): string {
  if (!titleLine) return "Daily report";
  const cleaned = stripEmoji(titleLine);
  const weekMatch = cleaned.match(
    /week\s+of\s+([A-Za-z]+)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/i,
  );
  if (weekMatch) {
    const rawMonth = weekMatch[1].toLowerCase();
    const month = MONTH_EXPANSIONS[rawMonth] ?? weekMatch[1];
    const day = Number(weekMatch[2]);
    return `Catch-up for the week of ${month} ${day}`;
  }
  if (/catch[-\s]?up/i.test(cleaned)) {
    return "Catch-up report";
  }
  return "Daily report";
}

function isNoteLine(line: string): boolean {
  const cleaned = stripEmoji(line);
  return (
    /^email\s+digest\s+unavailable\b/i.test(cleaned) ||
    /^quiet\s+morning\b/i.test(cleaned)
  );
}

function isDisclaimerLine(line: string): boolean {
  const cleaned = stripEmoji(line);
  return /^not\s+investment\s+advice\b/i.test(cleaned) || /^sources\s*:/i.test(cleaned);
}

function matchSectionHeading(
  line: string,
  usedIds: Set<string>,
): { id: string; title: string } | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (/^[•·▪▸–—*\-]\s/.test(trimmed) || trimmed.startsWith("•")) return null;
  if (/https?:\/\//i.test(trimmed)) return null;
  if (isTitleLine(trimmed) || isNoteLine(trimmed) || isDisclaimerLine(trimmed)) return null;

  const noEmoji = stripEmoji(trimmed);
  if (!noEmoji) return null;
  const headingCore = noEmoji
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/:\s*$/, "")
    .trim();

  for (const known of KNOWN_SECTIONS) {
    if (known.pattern.test(headingCore)) {
      return { id: known.id, title: known.title };
    }
  }

  // Unknown heading: either starts with an emoji (and is short, not a sentence)
  // or is ALL CAPS (at least 3 uppercase letters, no lowercase letters outside parentheticals).
  const startsWithEmoji = hasLeadingEmoji(trimmed);
  const letters = headingCore.match(/[A-Za-z]/g) ?? [];
  const hasLower = /[a-z]/.test(headingCore);
  const isAllCaps =
    letters.length >= 3 &&
    !hasLower &&
    !headingCore.startsWith("$") &&
    headingCore.length <= 80;
  const isEmojiHeading =
    startsWithEmoji &&
    headingCore.length > 0 &&
    headingCore.length <= 80 &&
    !headingCore.startsWith("$") &&
    !/[.!?]$/.test(headingCore);

  if (isAllCaps || isEmojiHeading) {
    const title = noEmoji.replace(/:\s*$/, "").trim();
    const baseId =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "section";
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix++}`;
    }
    return { id, title };
  }

  return null;
}

export function siteNameForUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (SITE_NAMES[host]) return SITE_NAMES[host];
    return host;
  } catch {
    return url;
  }
}

function cleanBareUrl(raw: string): string {
  let url = raw;
  while (/[.,;:!?]$/.test(url)) {
    url = url.slice(0, -1);
  }
  while (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
    url = url.slice(0, -1);
  }
  return url;
}

function extractLinksAndCleanText(raw: string): { text: string; links: ReportLink[] } {
  const seen = new Set<string>();
  const links: ReportLink[] = [];

  const withoutUrls = raw.replace(URL_TOKEN_RE, (_match, parenUrl?: string, bareUrl?: string) => {
    const candidate = cleanBareUrl(parenUrl ?? bareUrl ?? "");
    if (/^https:\/\//i.test(candidate)) {
      try {
        // Validate URL structure
        const parsed = new URL(candidate);
        if (parsed.protocol === "https:") {
          if (!seen.has(candidate)) {
            seen.add(candidate);
            links.push({ url: candidate, site: siteNameForUrl(candidate) });
          }
        }
      } catch {
        // Ignore malformed URLs
      }
    }
    return " ";
  });

  const cleaned = stripEmoji(
    withoutUrls
      .replace(SOURCE_TAG_RE, "")
      .replace(/\bFirm\s+site:\s*/gi, "")
      .replace(/\(\s*\)/g, "")
      .replace(/\s+([.,;:!?])/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim(),
  );

  return { text: cleaned, links };
}

function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function parseFirmAndText(rest: string): { firm: string; text: string } {
  const trimmed = rest.trim();
  const colonIdx = trimmed.indexOf(": ");
  if (colonIdx > 0 && colonIdx < 60) {
    const candidate = trimmed.slice(0, colonIdx).trim();
    if (candidate && !candidate.includes(". ")) {
      return {
        firm: candidate,
        text: trimmed.slice(colonIdx + 2).trim(),
      };
    }
  }
  return { firm: "", text: trimmed };
}

const PARSED_ITEMS = new WeakSet<ReportItem>();
const TICKER_LABEL_ITEMS = new WeakSet<ReportItem>();

function markParsedItem(item: ReportItem, isTickerLabel: boolean): ReportItem {
  PARSED_ITEMS.add(item);
  if (isTickerLabel) TICKER_LABEL_ITEMS.add(item);
  return item;
}

function parseBulletItem(rawLine: string): ReportItem {
  const withoutBullet = rawLine.trim().replace(/^•\s*/, "");
  const { text: cleaned, links } = extractLinksAndCleanText(withoutBullet);

  // 1. Starts with ticker(s) (with `$`, or uppercase ticker without `$` followed by `(sub)` or ` — `)
  const dollarTickerRe =
    /^(\$[A-Z0-9][A-Z0-9.-]{0,11}(?:\s*\/\s*\$?[A-Z0-9][A-Z0-9.-]{0,11})*)(?:\s*\(([^)]{1,50})\))?(\s*[—–]\s*|\s*:\s*|\s+)(.*)$/;
  const bareTickerRe =
    /^([A-Z][A-Z0-9.-]{1,11}(?:\s*\/\s*[A-Z][A-Z0-9.-]{1,11})*)(?:\s*\(([^)]{1,50})\))?(\s*[—–]\s*|\s*:\s*)(.*)$/;
  const bareTickerWithSubRe =
    /^([A-Z][A-Z0-9.-]{1,11}(?:\s*\/\s*[A-Z][A-Z0-9.-]{1,11})*)\s*\(([^)]{1,50})\)(\s+)(.*)$/;

  const dollarMatch = cleaned.match(dollarTickerRe);
  if (dollarMatch) {
    const label = dollarMatch[1]
      .split(/\s*\/\s*/)
      .map((t) => t.replace(/^\$/, ""))
      .join(" / ");
    const sub = (dollarMatch[2] ?? "").trim();
    const sep = dollarMatch[3] ?? "";
    const rest = (dollarMatch[4] ?? "").trim();
    const hasDash = /[—–]/.test(sep);
    const { firm, text } = hasDash ? parseFirmAndText(rest) : { firm: "", text: rest };
    return markParsedItem({ label, sub, firm, text: capitalizeFirst(text), links }, true);
  }

  const bareMatch = cleaned.match(bareTickerRe) ?? cleaned.match(bareTickerWithSubRe);
  if (bareMatch) {
    const rawLabel = bareMatch[1].trim();
    // Ensure bare ticker looks like a ticker (all uppercase, not a single non-ticker word)
    if (rawLabel === rawLabel.toUpperCase() && /[A-Z]{2,}/.test(rawLabel)) {
      const label = rawLabel
        .split(/\s*\/\s*/)
        .map((t) => t.replace(/^\$/, ""))
        .join(" / ");
      const sub = (bareMatch[2] ?? "").trim();
      const sep = bareMatch[3] ?? "";
      const rest = (bareMatch[4] ?? "").trim();
      const hasDash = /[—–]/.test(sep);
      const { firm, text } = hasDash ? parseFirmAndText(rest) : { firm: "", text: rest };
      return markParsedItem(
        { label, sub, firm, text: capitalizeFirst(text), links },
        Boolean(sub),
      );
    }
  }

  // 2. Leading name before ` — ` (or ` – `)
  const dashMatch = cleaned.match(/^([^—–]{1,40}?)\s+[—–]\s+(.+)$/);
  if (dashMatch) {
    const candidateLabel = dashMatch[1].trim();
    const rest = dashMatch[2].trim();
    if (candidateLabel && !candidateLabel.includes(". ")) {
      const { firm, text } = parseFirmAndText(rest);
      return markParsedItem(
        { label: candidateLabel, sub: "", firm, text: capitalizeFirst(text), links },
        false,
      );
    }
  }

  // A name guessed from the first words (no ticker, no dash) only labels the row. The sentence is cut
  // only where the format makes it safe: "Name: text", "Name, text" and "Name on topic". Anything else
  // ("Taiwan barred short sales...", "Fund X's letter disclosed...") keeps its full sentence, so a
  // wrong guess can never garble what the report says.
  const guessed = (name: string, sep: string, rest: string): ReportItem => {
    const label = name.replace(/(?:'s|')$/i, "").trim();
    const explicit = /^[:,]/.test(sep.trim());
    const cut = !/'s?$/i.test(name) && (explicit || /^on\s/.test(rest));
    return markParsedItem(
      { label, sub: "", firm: "", text: cut ? capitalizeFirst(rest) : cleaned, links },
      false,
    );
  };

  // 3. Leading "The <Cap> <Cap>" name (e.g. "The Bear Cave") before colon or lowercase verb
  const theNameMatch = cleaned.match(
    /^(The\s+[A-Z][A-Za-z0-9'.-]*(?:\s+[A-Z][A-Za-z0-9'.-]*){1,2})(:\s+|\s+(?=[a-z]))(.+)$/,
  );
  if (theNameMatch && theNameMatch[3].trim().length >= 3) {
    return guessed(theNameMatch[1].trim(), theNameMatch[2], theNameMatch[3].trim());
  }

  // 4. First one or two capitalised words if that reads as a name
  const twoWordMatch = cleaned.match(
    /^([A-Z][A-Za-z0-9'.-]*\s+[A-Z][A-Za-z0-9'.-]*)(:\s+|,\s+|\s+(?=[a-z]))(.+)$/,
  );
  if (twoWordMatch) {
    const firstWord = twoWordMatch[1].split(/\s+/)[0];
    const rest = twoWordMatch[3].trim();
    if (!NON_NAME_STARTERS.has(firstWord) && rest.length >= 3) {
      return guessed(twoWordMatch[1].trim(), twoWordMatch[2], rest);
    }
  }

  const oneWordMatch = cleaned.match(
    /^([A-Z][A-Za-z0-9'.-]*)(:\s+|,\s+|\s+(?=[a-z]))(.+)$/,
  );
  if (oneWordMatch) {
    const word = oneWordMatch[1].trim();
    const rest = oneWordMatch[3].trim();
    if (!NON_NAME_STARTERS.has(word) && word.length >= 2 && rest.length >= 3) {
      return guessed(word, oneWordMatch[2], rest);
    }
  }

  return markParsedItem({ label: "", sub: "", firm: "", text: cleaned, links }, false);
}

function parsePlainParagraphItem(rawLine: string): ReportItem {
  const { text, links } = extractLinksAndCleanText(rawLine);
  return markParsedItem({ label: "", sub: "", firm: "", text, links }, false);
}

function formatLabelList(labels: string[]): string {
  const unique: string[] = [];
  for (const label of labels) {
    if (label && !unique.includes(label)) unique.push(label);
  }
  if (unique.length === 0) return "";
  if (unique.length === 1) return unique[0];
  if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
  if (unique.length === 3) return `${unique[0]}, ${unique[1]} and ${unique[2]}`;
  return `${unique[0]}, ${unique[1]}, ${unique[2]} and ${unique.length - 3} more`;
}

function sectionCountPhrase(section: ReportSection): string {
  const n = section.items.length;
  switch (section.id) {
    case "new":
      return n === 1 ? "1 new short report" : `${n} new short reports`;
    case "followups":
      return n === 1 ? "1 follow-up" : `${n} follow-ups`;
    case "rules":
      return n === 1 ? "1 rule and market change" : `${n} rule and market changes`;
    case "exits":
      return n === 1 ? "1 executive exit" : `${n} executive exits`;
    case "look":
      return n === 1 ? "1 item worth a look" : `${n} items worth a look`;
    default:
      return `${n} ${section.title.toLowerCase()}`;
  }
}

function joinWithAnd(parts: string[]): string {
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function buildHeadlineAndSummary(
  sections: ReportSection[],
  existingHeadline: string,
  existingSummary: string,
): { headline: string; summary: string } {
  const newSection = sections.find((s) => s.id === "new" && s.items.length > 0);
  const followupsSection = sections.find((s) => s.id === "followups" && s.items.length > 0);

  let headline = existingHeadline;
  let leadSectionId: string | null = null;

  if (!headline) {
    if (newSection) {
      leadSectionId = "new";
      const n = newSection.items.length;
      const prefix = n === 1 ? "1 new short report" : `${n} new short reports`;
      const labels = formatLabelList(newSection.items.map((item) => item.label));
      headline = labels ? `${prefix}: ${labels}` : prefix;
    } else if (followupsSection) {
      leadSectionId = "followups";
      const n = followupsSection.items.length;
      const prefix = n === 1 ? "1 follow-up" : `${n} follow-ups`;
      const labels = formatLabelList(followupsSection.items.map((item) => item.label));
      headline = labels ? `${prefix}: ${labels}` : prefix;
    } else {
      headline = "A quiet morning";
    }
  } else if (newSection) {
    leadSectionId = "new";
  }

  let summary = existingSummary;
  if (!summary) {
    const otherSections = sections.filter(
      (s) => s.items.length > 0 && s.id !== leadSectionId,
    );
    if (otherSections.length > 0) {
      const phrases = otherSections.map(sectionCountPhrase);
      const joined = joinWithAnd(phrases);
      summary = leadSectionId ? `Plus ${joined}.` : `${capitalizeFirst(joined)}.`;
    } else {
      summary = "";
    }
  }

  return { headline, summary };
}

export function parseShortSellingReport(
  body: string,
  createdAt: string,
): ShortSellingReport {
  const { dateKey, dateLabel } = formatCentralDate(createdAt);
  const rawLines = body.replace(/\r\n?/g, "\n").split("\n");

  let titleLine: string | null = null;
  const preambleLines: string[] = [];
  const notes: string[] = [];
  const sections: ReportSection[] = [];
  const usedIds = new Set<string>();
  let currentSection: ReportSection | null = null;

  for (const raw of rawLines) {
    const line = raw.trim();
    if (!line) continue;

    if (!titleLine && !currentSection && preambleLines.length === 0 && notes.length === 0 && isTitleLine(line)) {
      titleLine = line;
      continue;
    }

    if (isDisclaimerLine(line)) {
      continue;
    }

    const heading = matchSectionHeading(line, usedIds);
    if (heading) {
      usedIds.add(heading.id);
      const existing = sections.find((s) => s.id === heading.id);
      if (existing) {
        currentSection = existing;
      } else {
        currentSection = { id: heading.id, title: heading.title, items: [] };
        sections.push(currentSection);
      }
      continue;
    }

    if (!currentSection) {
      if (isNoteLine(line)) {
        const cleanedNote = stripEmoji(line);
        if (cleanedNote) notes.push(cleanedNote);
        continue;
      }
      if (line.startsWith("•")) {
        // Bullet before any section heading: create a fallback section so nothing is dropped
        const fallback: ReportSection = { id: "notes-items", title: "Report notes", items: [] };
        usedIds.add(fallback.id);
        sections.push(fallback);
        currentSection = fallback;
        currentSection.items.push(parseBulletItem(line));
        continue;
      }
      const cleanedLine = stripEmoji(line);
      if (cleanedLine) {
        if (preambleLines.length < 2) {
          preambleLines.push(cleanedLine);
        } else {
          notes.push(cleanedLine);
        }
      }
      continue;
    }

    // Inside a section
    if (line.startsWith("•")) {
      const item = parseBulletItem(line);
      if (item.label || item.firm || item.text || item.links.length > 0) {
        currentSection.items.push(item);
      }
    } else {
      // Unplaceable line inside a section: keep as a plain paragraph so content is never dropped
      const item = parsePlainParagraphItem(line);
      if (item.text || item.links.length > 0) {
        currentSection.items.push(item);
      }
    }
  }

  const nonEmptySections = sections.filter((s) => s.items.length > 0);
  const { headline, summary } = buildHeadlineAndSummary(
    nonEmptySections,
    preambleLines[0] ?? "",
    preambleLines[1] ?? "",
  );

  return {
    dateKey,
    dateLabel,
    edition: parseEdition(titleLine),
    headline,
    summary,
    hasOwnHeadline: preambleLines.length > 0,
    notes,
    sections: nonEmptySections,
    disclaimer: REPORT_DISCLAIMER,
  };
}

const SPLIT_WINDOW_MS = 2 * 60 * 1000;

function firstNonEmptyLine(body: string): string {
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = raw.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export function isShortSellingReportTitleLine(body: string): boolean {
  const first = firstNonEmptyLine(body);
  return first.length > 0 && TITLE_LINE_RE.test(first) && isTitleLine(first);
}

export function shortSellingReportDateKey(createdAt: string): string | null {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return formatCentralDate(createdAt).dateKey;
}

export type ShortSellingReportMessageInput = {
  room?: string | null;
  author_label?: string | null;
  body: string;
  created_at: string;
  deleted_at?: string | null;
  removed?: boolean;
  pending?: boolean;
  bot_slug?: string | null;
  agent?: unknown;
};

/**
 * Returns the US Central dateKey (YYYY-MM-DD) for a chat message when it is a
 * Short Selling News report in the `short-selling-news` room (posted by the
 * Short Selling News bot and starting with the report title line); null otherwise.
 */
export function shortSellingReportPageDateKey(
  message: ShortSellingReportMessageInput,
): string | null {
  if (message.room !== SHORT_SELLING_NEWS_ROOM) return null;
  if (message.removed || message.deleted_at || message.pending) return null;
  if (message.bot_slug || message.agent) return null;
  if ((message.author_label ?? "").trim() !== SHORT_SELLING_NEWS_AUTHOR) return null;
  if (typeof message.body !== "string" || !isShortSellingReportTitleLine(message.body)) return null;
  return shortSellingReportDateKey(message.created_at);
}

export function shortSellingReportPageHref(
  message: ShortSellingReportMessageInput,
): string | null {
  const dateKey = shortSellingReportPageDateKey(message);
  return dateKey ? `/chat/short-selling-news/${dateKey}` : null;
}

/**
 * Join consecutive split messages posted within two minutes by the same author,
 * parse each report, keep the latest message when multiple share a US Central dateKey,
 * and return reports sorted newest-first.
 */
export function parseShortSellingReports(
  messages: readonly RawReportMessage[],
): ShortSellingReport[] {
  const chronological = [...messages]
    .filter((m) => typeof m.body === "string" && m.body.trim().length > 0)
    .sort((a, b) => {
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      if (ta !== tb) return ta - tb;
      return (a.id ?? "").localeCompare(b.id ?? "");
    });

  const combined: Array<{ author: string; body: string; created_at: string; lastTime: number }> = [];
  for (const msg of chronological) {
    const author = (msg.author_label ?? SHORT_SELLING_NEWS_AUTHOR).trim();
    const time = new Date(msg.created_at).getTime();
    const prev = combined[combined.length - 1];
    const startsNewReport = isShortSellingReportTitleLine(msg.body);

    if (
      prev &&
      prev.author === author &&
      !startsNewReport &&
      !Number.isNaN(time) &&
      !Number.isNaN(prev.lastTime) &&
      time - prev.lastTime <= SPLIT_WINDOW_MS
    ) {
      prev.body = `${prev.body}\n${msg.body}`;
      prev.lastTime = time;
      prev.created_at = msg.created_at;
    } else {
      combined.push({ author, body: msg.body, created_at: msg.created_at, lastTime: time });
    }
  }

  const byDate = new Map<string, { report: ShortSellingReport; time: number }>();
  for (const entry of combined) {
    const report = parseShortSellingReport(entry.body, entry.created_at);
    const existing = byDate.get(report.dateKey);
    if (!existing || entry.lastTime >= existing.time) {
      byDate.set(report.dateKey, { report, time: entry.lastTime });
    }
  }

  return [...byDate.values()]
    .map((entry) => entry.report)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

const VALID_TICKER_RE = /^[A-Z]{1,6}(?:\.[A-Z0-9]{1,3})?$/;
const TEXT_DOLLAR_TOKEN_RE = /(?<![A-Za-z0-9_])\$([A-Za-z][A-Za-z0-9.]*)/g;

function normalizeTickerToken(raw: string): string | null {
  const cleaned = raw.trim().replace(/^\$/, "").replace(/\.+$/, "").toUpperCase();
  return VALID_TICKER_RE.test(cleaned) ? cleaned : null;
}

function itemHasRecognizedTickerLabel(item: ReportItem): boolean {
  if (PARSED_ITEMS.has(item)) {
    return TICKER_LABEL_ITEMS.has(item);
  }
  const label = item.label.trim();
  if (!label) return false;
  if (label.startsWith("$")) return true;
  return Boolean(item.sub.trim()) && label === label.toUpperCase();
}

/**
 * Returns the unique stock tickers mentioned across all sections of a parsed
 * Short Selling News report, in order of first appearance, uppercase and without `$`.
 */
export function extractShortSellingReportTickers(
  report: Pick<ShortSellingReport, "sections">,
): string[] {
  const seen = new Set<string>();
  const tickers: string[] = [];

  const add = (raw: string) => {
    const symbol = normalizeTickerToken(raw);
    if (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      tickers.push(symbol);
    }
  };

  for (const section of report.sections) {
    for (const item of section.items) {
      if (item.label && itemHasRecognizedTickerLabel(item)) {
        for (const part of item.label.split(/\s*\/\s*/)) {
          add(part);
        }
      }
      if (item.sub) {
        for (const match of item.sub.matchAll(TEXT_DOLLAR_TOKEN_RE)) {
          add(match[1]);
        }
      }
      if (item.text) {
        for (const match of item.text.matchAll(TEXT_DOLLAR_TOKEN_RE)) {
          add(match[1]);
        }
      }
    }
  }

  return tickers;
}
