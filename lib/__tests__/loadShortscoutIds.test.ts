import { it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { externalFile, loadIds } from "../../scripts/load-shortscout-ids";

const header = "email,user_id,user_level,full_name,display_name,email_confirmed,created_at";
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const line = (email: string, n: number, confirmed = true) => `${email}@example.test,${id(n)},free,"a, ""b""
c",,${confirmed},`;
it("rejects repository files", () => expect(() => externalFile("package.json")).toThrow("invalid_file"));
it("loads only unambiguous, confirmed, unassigned IDs into existing rows", async () => {
  const people = ["first", "assigned", "duplicate", "unconfirmed", "conflict", "existing"].map((name, i) => ({
    email: name + "@example.test",
    id: i,
    shortscout_id: i === 1 ? id(2) : i === 5 ? id(9) : null,
  }));
  const update = vi.fn((patch: object) => {
    const query = { eq: () => query, is: () => query, select: () => ({ data: [patch] }) };
    return query;
  });
  const db = {
    from: (table: string) => {
      expect(table).toBe("member_people");
      return {
        select: () => ({
          in: (field: "email" | "shortscout_id", keys: string[]) => ({
            data: people.filter((p) => keys.includes(p[field] ?? "")),
          }),
        }),
        update,
      };
    },
  } as unknown as SupabaseClient;
  const csv = [
    header,
    line("FIRST", 1),
    line("first", 1),
    line("assigned", 2),
    line("duplicate", 3),
    line("Duplicate", 4),
    line("unconfirmed", 5, false),
    line("conflict", 9),
    line("unknown", 6),
    line("existing", 7),
  ].join("\r\n");
  expect(await loadIds(db, csv)).toMatchObject({
    unconfirmed: 1,
    ambiguous: 1,
    missing: 1,
    conflicts: 2,
    unchanged: 1,
    eligible: 1,
    written: 0,
  });
  expect(update).not.toHaveBeenCalled();
  expect((await loadIds(db, csv, true)).written).toBe(1);
  expect(update).toHaveBeenCalledExactlyOnceWith({ shortscout_id: id(1) });
  await expect(loadIds(db, header + '\n"broken', true)).rejects.toThrow("invalid_csv");
});
