import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A small in-memory stand-in for the Supabase client, enough for the webinar follow-up stores,
 * the unsubscribe store and the admin loaders: select / update / upsert with eq, in, gte, is,
 * order, range and maybeSingle. Delete is refused (nothing here may delete). Synthetic data only.
 */
type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

const PRIMARY_KEYS: Record<string, string[]> = {
  webinar_followup_sends: ["registration_id", "email_key"],
  webinar_reminder_sends: ["registration_id", "reminder"],
};

export function createFollowupFakeDb(initial: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(initial)) tables[name] = rows.map((r) => ({ ...r }));
  const ops: Array<{ table: string; op: string; columns?: string }> = [];
  const failTables = new Set<string>();

  const project = (row: Row, columns: string | null) => {
    if (!columns || columns === "*") return { ...row };
    const out: Row = {};
    for (const col of columns.split(",").map((c) => c.trim())) out[col] = row[col] ?? null;
    return out;
  };

  const builder = (table: string, op: "select" | "update" | "upsert", payload?: Row, opts?: { onConflict?: string; ignoreDuplicates?: boolean }, selectCols?: string) => {
    const filters: Filter[] = [];
    const orders: Array<{ col: string; ascending: boolean }> = [];
    let range: [number, number] | null = null;
    let columns: string | null = op === "select" ? (selectCols ?? "*") : null;
    let single = false;

    const exec = () => {
      ops.push({ table, op, columns: columns ?? undefined });
      if (failTables.has(table)) return { data: null, error: { message: "simulated_failure" } };
      const rows = (tables[table] ??= []);
      if (op === "select") {
        let found = rows.filter((r) => filters.every((f) => f(r)));
        if (orders.length) {
          found = [...found].sort((a, b) => {
            for (const o of orders) {
              const av = String(a[o.col] ?? "");
              const bv = String(b[o.col] ?? "");
              if (av !== bv) return o.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
            }
            return 0;
          });
        }
        if (range) found = found.slice(range[0], range[1] + 1);
        const data = found.map((r) => project(r, columns));
        return { data: single ? (data[0] ?? null) : data, error: null };
      }
      if (op === "update") {
        const matched = rows.filter((r) => filters.every((f) => f(r)));
        for (const r of matched) Object.assign(r, payload);
        return { data: columns ? matched.map((r) => project(r, columns)) : null, error: null };
      }
      const keys = PRIMARY_KEYS[table] ?? ["id"];
      const exists = rows.some((r) => keys.every((k) => r[k] === payload![k]));
      if (exists) {
        if (opts?.ignoreDuplicates) return { data: columns ? [] : null, error: null };
        return { data: null, error: { code: "23505", message: "duplicate key" } };
      }
      const created = { ...payload };
      rows.push(created);
      return { data: columns ? [project(created, columns)] : null, error: null };
    };

    const b = {
      select(cols?: string) {
        columns = cols ?? "*";
        return b;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return b;
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(r[col]));
        return b;
      },
      gte(col: string, val: string) {
        filters.push((r) => r[col] !== null && r[col] !== undefined && String(r[col]) >= val);
        return b;
      },
      is(col: string, val: null) {
        filters.push((r) => (r[col] ?? null) === val);
        return b;
      },
      order(col: string, o?: { ascending?: boolean }) {
        orders.push({ col, ascending: o?.ascending ?? true });
        return b;
      },
      range(from: number, to: number) {
        range = [from, to];
        return b;
      },
      maybeSingle() {
        single = true;
        return b;
      },
      then<T1 = unknown, T2 = never>(
        onfulfilled?: ((v: ReturnType<typeof exec>) => T1 | PromiseLike<T1>) | null,
        onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
      ) {
        return Promise.resolve().then(exec).then(onfulfilled, onrejected);
      },
    };
    return b;
  };

  const db = {
    from(table: string) {
      return {
        select: (cols?: string) => builder(table, "select", undefined, undefined, cols),
        update: (patch: Row) => builder(table, "update", patch),
        upsert: (row: Row, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => builder(table, "upsert", row, opts),
        delete: () => {
          ops.push({ table, op: "delete" });
          throw new Error("delete is not allowed in these tests");
        },
      };
    },
  } as unknown as SupabaseClient;

  return { db, tables, ops, failTables };
}
