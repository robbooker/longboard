// 12-08 incident: the paper/live label came from which sign-in button was used, and a paper sign-in
// opened a real-money account. These helpers read what TradeZero ITSELF says an account is, so order
// actions can be refused unless the account is confirmed paper.

const PAPER_WORDS = new Set(["paper", "demo"]);

function typeOf(obj) {
  if (!obj || typeof obj !== "object") return null;
  const raw = obj.accountType;
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().slice(0, 24);
  return cleaned.length > 0 ? cleaned : null;
}

function idOf(obj) {
  if (!obj || typeof obj !== "object") return null;
  const raw = obj.account ?? obj.accountId;
  return typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : null;
}

/** accountType from GET /v1/api/account/{id} (flat, or nested under `account`). */
export function accountTypeFromDetail(body, accountId) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const inner = body.account && typeof body.account === "object" ? body.account : body;
  const id = idOf(inner);
  // If the reply names an account, it must be the one we asked about.
  if (id !== null && id !== accountId) return null;
  return typeOf(inner);
}

/** accountType of `accountId` from GET /v1/api/accounts (array or `{ accounts: [...] }`). */
export function accountTypeFromList(body, accountId) {
  const rows = Array.isArray(body) ? body : body && typeof body === "object" && Array.isArray(body.accounts) ? body.accounts : [];
  for (const row of rows) {
    if (idOf(row) === accountId) return typeOf(row);
  }
  return null;
}

/** True only when TradeZero's own word for the account is a paper word. Anything else is not paper. */
export function isConfirmedPaper(accountType) {
  return typeof accountType === "string" && PAPER_WORDS.has(accountType.trim().toLowerCase());
}
