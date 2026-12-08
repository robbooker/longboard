// 12-08 incident: the paper/live label came from which sign-in button was used, and a paper sign-in
// opened a real-money account. These helpers read what TradeZero ITSELF says an account is, so order
// actions can be refused unless the account is confirmed paper.
//
// Fail closed: anything missing, malformed, conflicting or unrecognised is "not confirmed paper".

const PAPER_WORDS = new Set(["paper", "demo"]);

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** An id is a non-empty string or a finite number; anything else is malformed. */
function scalarId(v) {
  if (typeof v === "string") {
    const t = v.trim();
    return t.length > 0 ? t : null;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** True only when the COMPLETE word TradeZero gave is a paper word (no truncation, no partial match). */
export function isConfirmedPaper(accountType) {
  return typeof accountType === "string" && PAPER_WORDS.has(accountType.trim().toLowerCase());
}

/**
 * Reads GET /v1/api/account/{id} (flat, or nested under `account`).
 * Returns { kind: "type", type } | { kind: "absent" } | { kind: "conflict" }.
 *  - every account id the reply names (outer or nested) must be the one we asked about;
 *  - every accountType it carries must be a string and they must all agree.
 */
export function readAccountDetail(body, accountId) {
  if (body === null || body === undefined) return { kind: "absent" };
  if (!isPlain(body)) return { kind: "conflict" };

  const ids = [];
  const holders = [body];
  if ("accountId" in body) ids.push(scalarId(body.accountId));
  if ("account" in body) {
    if (isPlain(body.account)) {
      const inner = body.account;
      holders.push(inner);
      if ("account" in inner) ids.push(scalarId(inner.account));
      if ("accountId" in inner) ids.push(scalarId(inner.accountId));
    } else {
      ids.push(scalarId(body.account));
    }
  }
  if (ids.some((id) => id === null || id !== accountId)) return { kind: "conflict" };

  const types = holders.filter((h) => "accountType" in h && h.accountType !== null && h.accountType !== undefined).map((h) => h.accountType);
  if (types.length === 0) return { kind: "absent" };
  if (types.some((t) => typeof t !== "string" || t.trim().length === 0)) return { kind: "conflict" };
  const distinct = new Set(types.map((t) => t.trim().toLowerCase()));
  if (distinct.size !== 1) return { kind: "conflict" };
  return { kind: "type", type: types[0].trim() };
}

/**
 * Reads GET /v1/api/accounts (array or `{ accounts: [...] }`) for `accountId`.
 * Every row for that account must carry the same string type; otherwise it is a conflict.
 */
export function readAccountList(body, accountId) {
  if (body === null || body === undefined) return { kind: "absent" };
  const rows = Array.isArray(body) ? body : isPlain(body) && Array.isArray(body.accounts) ? body.accounts : null;
  if (rows === null) return { kind: "absent" };

  const types = [];
  for (const row of rows) {
    if (!isPlain(row)) continue;
    const rowIds = [];
    if ("account" in row) rowIds.push(scalarId(row.account));
    if ("accountId" in row) rowIds.push(scalarId(row.accountId));
    if (!rowIds.includes(accountId)) continue;
    // A row that names our account AND another id is malformed.
    if (rowIds.some((id) => id !== accountId)) return { kind: "conflict" };
    if (!("accountType" in row) || row.accountType === null || row.accountType === undefined) continue;
    if (typeof row.accountType !== "string" || row.accountType.trim().length === 0) return { kind: "conflict" };
    types.push(row.accountType.trim());
  }
  if (types.length === 0) return { kind: "absent" };
  if (new Set(types.map((t) => t.toLowerCase())).size !== 1) return { kind: "conflict" };
  return { kind: "type", type: types[0] };
}

/**
 * The one decision: is this account confirmed paper?
 *  - a conflict anywhere, or any non-paper word anywhere, is NOT paper;
 *  - at least one source must positively say a paper word;
 *  - the other source may be silent, but may not disagree.
 * Returns { paper: boolean, accountType: string } (accountType is for the log line only).
 */
export function decideConfirmedPaper(detail, list) {
  for (const src of [detail, list]) {
    if (src.kind === "conflict") return { paper: false, accountType: "conflict" };
    if (src.kind === "type" && !isConfirmedPaper(src.type)) return { paper: false, accountType: src.type };
  }
  const positive = [detail, list].find((src) => src.kind === "type");
  if (!positive) return { paper: false, accountType: "unknown" };
  return { paper: true, accountType: positive.type };
}
