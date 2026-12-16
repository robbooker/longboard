/**
 * A small Kit (ConvertKit) v4 client for the webinar tagging job. Only the five calls the job
 * needs, each one HTTP request, so the caller can pace every request against Kit's rate limit.
 * Errors are short codes (kit_<status>_<step>) and never carry an email address or a name.
 */

export const KIT_API_BASE = "https://api.kit.com/v4";
const REQUEST_TIMEOUT_MS = 10_000;

export type KitResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

export interface KitTag {
  id: number;
  name: string;
}

export interface KitTagPage {
  tags: KitTag[];
  nextCursor: string | null;
}

export interface KitClient {
  /** Create the subscriber, or update the first name of the one with this email. */
  upsertSubscriber(email: string, firstName: string): Promise<KitResult<null>>;
  /** One page of the account's tags. */
  listTags(cursor: string | null): Promise<KitResult<KitTagPage>>;
  /** Create a tag (Kit answers with the existing tag when the name is taken). */
  createTag(name: string): Promise<KitResult<KitTag>>;
  /** Tag a subscriber by email. Tagging someone who already has the tag is harmless. */
  tagSubscriber(tagId: number, email: string): Promise<KitResult<null>>;
  /** Remove a tag from a subscriber by email. Not having the tag counts as done. */
  untagSubscriber(tagId: number, email: string): Promise<KitResult<null>>;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

function fail<T>(status: number, step: string): KitResult<T> {
  return { ok: false, status, error: status > 0 ? `kit_${status}_${step}` : `kit_network_${step}` };
}

function asTag(value: unknown): KitTag | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { id?: unknown; name?: unknown };
  const id = typeof row.id === "number" ? row.id : Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof row.name !== "string") return null;
  return { id, name: row.name };
}

/** The real client. `fetchImpl` is only swapped in tests. */
export function kitHttpClient(apiKey: string, fetchImpl: FetchLike = (url, init) => fetch(url, init)): KitClient {
  const request = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    try {
      const res = await fetchImpl(`${KIT_API_BASE}${path}`, {
        method,
        headers: {
          "X-Kit-Api-Key": apiKey,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const json = res.status === 204 ? null : await res.json().catch(() => null);
      return { status: res.status, json };
    } catch {
      return { status: 0, json: null };
    }
  };
  const isOk = (status: number) => status >= 200 && status < 300;

  return {
    async upsertSubscriber(email, firstName) {
      const { status } = await request("POST", "/subscribers", { email_address: email, first_name: firstName });
      return isOk(status) ? { ok: true, value: null } : fail(status, "subscriber");
    },
    async listTags(cursor) {
      const query = new URLSearchParams({ per_page: "1000" });
      if (cursor) query.set("after", cursor);
      const { status, json } = await request("GET", `/tags?${query.toString()}`);
      if (!isOk(status)) return fail(status, "list_tags");
      const body = (json ?? {}) as { tags?: unknown; pagination?: { has_next_page?: unknown; end_cursor?: unknown } };
      const tags = Array.isArray(body.tags) ? body.tags.map(asTag).filter((t): t is KitTag => t !== null) : [];
      const next = body.pagination?.has_next_page === true && typeof body.pagination.end_cursor === "string"
        ? body.pagination.end_cursor
        : null;
      return { ok: true, value: { tags, nextCursor: next } };
    },
    async createTag(name) {
      const { status, json } = await request("POST", "/tags", { name });
      if (!isOk(status)) return fail(status, "create_tag");
      const tag = asTag((json as { tag?: unknown } | null)?.tag);
      return tag ? { ok: true, value: tag } : fail(status, "create_tag");
    },
    async tagSubscriber(tagId, email) {
      const { status } = await request("POST", `/tags/${tagId}/subscribers`, { email_address: email });
      return isOk(status) ? { ok: true, value: null } : fail(status, "tag");
    },
    async untagSubscriber(tagId, email) {
      const { status } = await request("DELETE", `/tags/${tagId}/subscribers`, { email_address: email });
      return isOk(status) || status === 404 ? { ok: true, value: null } : fail(status, "untag");
    },
  };
}
