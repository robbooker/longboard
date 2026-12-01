import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  originAllowed: vi.fn(),
  from: vi.fn(),
  loadAll: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));

vi.mock("@/lib/chatAdmin", () => ({
  requestOriginAllowed: mocks.originAllowed,
  createChatAdminClient: () => ({ from: mocks.from }),
}));

vi.mock("@/lib/webinarCalendar/load", () => ({
  loadAllWebinarSchedule: mocks.loadAll,
}));

import { GET as getSchedule } from "@/app/api/admin/webinar-schedule/route";
import { POST as createSeries } from "@/app/api/admin/webinar-schedule/series/route";
import {
  PATCH as updateSeries,
  DELETE as deleteSeries,
} from "@/app/api/admin/webinar-schedule/series/[id]/route";
import { POST as createDate } from "@/app/api/admin/webinar-schedule/dates/route";
import { DELETE as deleteDate } from "@/app/api/admin/webinar-schedule/dates/[id]/route";

const SERIES_ID = "11111111-1111-4111-8111-111111111111";
const DATE_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_USER = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.test", role: "admin" as const };

function jsonReq(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("admin webinar-schedule API routes", () => {
  beforeEach(() => {
    mocks.requireAdmin.mockReset();
    mocks.originAllowed.mockReset();
    mocks.from.mockReset();
    mocks.loadAll.mockReset();
    mocks.originAllowed.mockReturnValue(true);
    mocks.requireAdmin.mockResolvedValue({ ok: true, user: ADMIN_USER });
  });

  it("refuses non-admins (403) and unauthenticated callers (401) across all routes", async () => {
    mocks.requireAdmin.mockResolvedValue({ ok: false, status: 403, error: "admin_only" });

    expect((await getSchedule(jsonReq("https://chat.test/api/admin/webinar-schedule", "GET"))).status).toBe(403);
    expect(
      (await createSeries(jsonReq("https://chat.test/api/admin/webinar-schedule/series", "POST", {}))).status,
    ).toBe(403);
    expect(
      (
        await updateSeries(jsonReq(`https://chat.test/api/admin/webinar-schedule/series/${SERIES_ID}`, "PATCH", {}), {
          params: Promise.resolve({ id: SERIES_ID }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await deleteSeries(jsonReq(`https://chat.test/api/admin/webinar-schedule/series/${SERIES_ID}`, "DELETE"), {
          params: Promise.resolve({ id: SERIES_ID }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await createDate(jsonReq("https://chat.test/api/admin/webinar-schedule/dates", "POST", {}))).status,
    ).toBe(403);
    expect(
      (
        await deleteDate(jsonReq(`https://chat.test/api/admin/webinar-schedule/dates/${DATE_ID}`, "DELETE"), {
          params: Promise.resolve({ id: DATE_ID }),
        })
      ).status,
    ).toBe(403);

    mocks.requireAdmin.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await getSchedule(jsonReq("https://chat.test/api/admin/webinar-schedule", "GET"))).status).toBe(401);
  });

  it("refuses cross-origin writes with 403", async () => {
    mocks.originAllowed.mockReturnValue(false);
    const res = await createSeries(
      jsonReq("https://chat.test/api/admin/webinar-schedule/series", "POST", { room_slug: "club" }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "origin_not_allowed" });
  });

  it("rejects bad series inputs with 400 and clear error codes", async () => {
    const valid = {
      room_slug: "shortscout",
      title: "Mastermind Live Trading",
      weekdays: [1, 2, 3],
      start_time: "07:15",
      duration_minutes: 30,
      starts_on: "2026-12-01",
    };

    const badCases: Array<[Record<string, unknown>, string]> = [
      [{ ...valid, room_slug: "not-a-room" }, "invalid_room"],
      [{ ...valid, room_slug: "gainers" }, "invalid_room"],
      [{ ...valid, title: "Hi" }, "invalid_title"],
      [{ ...valid, weekdays: [] }, "invalid_weekdays"],
      [{ ...valid, weekdays: [0, 8] }, "invalid_weekdays"],
      [{ ...valid, start_time: "25:99" }, "invalid_time"],
      [{ ...valid, duration_minutes: 3 }, "invalid_duration"],
      [{ ...valid, duration_minutes: 500 }, "invalid_duration"],
      [{ ...valid, timezone: "Mars/Olympus" }, "invalid_timezone"],
      [{ ...valid, starts_on: "2026-02-30" }, "invalid_starts_on"],
      [{ ...valid, ends_on: "2026-11-30" }, "invalid_ends_on"],
    ];

    for (const [payload, expectedCode] of badCases) {
      const res = await createSeries(
        jsonReq("https://chat.test/api/admin/webinar-schedule/series", "POST", payload),
      );
      expect(res.status, expectedCode).toBe(400);
      const data = await res.json();
      expect(data.error, expectedCode).toBe(expectedCode);
    }
  });

  it("rejects bad date exception inputs and invalid IDs with 400", async () => {
    const badDates: Array<[Record<string, unknown>, string]> = [
      [{ kind: "other", on_date: "2026-12-10" }, "invalid_kind"],
      [{ kind: "extra", on_date: "bad-date", room_slug: "club", title: "Live", start_time: "07:00", duration_minutes: 30 }, "invalid_date"],
      [{ kind: "extra", on_date: "2026-12-10", room_slug: "gainers", title: "Live", start_time: "07:00", duration_minutes: 30 }, "invalid_room"],
      [{ kind: "extra", on_date: "2026-12-10", room_slug: "club", title: "No", start_time: "07:00", duration_minutes: 30 }, "invalid_title"],
      [{ kind: "extra", on_date: "2026-12-10", room_slug: "club", title: "Valid", start_time: "99:00", duration_minutes: 30 }, "invalid_time"],
      [{ kind: "extra", on_date: "2026-12-10", room_slug: "club", title: "Valid", start_time: "07:00", duration_minutes: 2 }, "invalid_duration"],
      [{ kind: "cancelled", on_date: "2026-12-10", series_id: "not-a-uuid" }, "invalid_series_id"],
      [{ kind: "cancelled", on_date: "2026-12-10", series_id: SERIES_ID, note: "x".repeat(201) }, "invalid_note"],
    ];

    for (const [payload, expectedCode] of badDates) {
      const res = await createDate(
        jsonReq("https://chat.test/api/admin/webinar-schedule/dates", "POST", payload),
      );
      expect(res.status, expectedCode).toBe(400);
      expect((await res.json()).error).toBe(expectedCode);
    }

    const badIdPatch = await updateSeries(
      jsonReq("https://chat.test/api/admin/webinar-schedule/series/not-a-uuid", "PATCH", { active: false }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(badIdPatch.status).toBe(400);
    expect((await badIdPatch.json()).error).toBe("invalid_id");

    const badIdDelete = await deleteDate(
      jsonReq("https://chat.test/api/admin/webinar-schedule/dates/not-a-uuid", "DELETE"),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(badIdDelete.status).toBe(400);
    expect((await badIdDelete.json()).error).toBe("invalid_id");
  });

  it("creates a valid series on POST /api/admin/webinar-schedule/series", async () => {
    const inserted = {
      id: SERIES_ID,
      room_slug: "shortscout",
      title: "Mastermind Live Trading",
      weekdays: [1, 2, 3],
      start_time: "07:15:00",
      duration_minutes: 30,
      timezone: "America/Chicago",
      starts_on: "2026-12-01",
      ends_on: null,
      active: true,
      updated_at: "2026-12-01T15:00:00.000Z",
    };
    mocks.from.mockReturnValue({
      insert: () => ({
        select: () => ({
          single: async () => ({ data: inserted, error: null }),
        }),
      }),
    });

    const res = await createSeries(
      jsonReq("https://chat.test/api/admin/webinar-schedule/series", "POST", {
        room_slug: "shortscout",
        title: "Mastermind Live Trading",
        weekdays: [3, 1, 2],
        start_time: "07:15",
        duration_minutes: 30,
        starts_on: "2026-12-01",
      }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ series: inserted });
  });

  it("updates and pauses a series on PATCH and strictly advances updated_at", async () => {
    const futureUpdatedAt = new Date(Date.now() + 60_000).toISOString();
    let capturedUpdate: Record<string, unknown> | null = null;
    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: SERIES_ID,
              room_slug: "shortscout",
              starts_on: "2026-12-01",
              ends_on: null,
              updated_at: futureUpdatedAt,
            },
            error: null,
          }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        capturedUpdate = payload;
        return {
          eq: () => ({
            select: () => ({
              single: async () => ({
                data: { id: SERIES_ID, room_slug: "shortscout", active: false, ...payload },
                error: null,
              }),
            }),
          }),
        };
      },
    }));

    const res = await updateSeries(
      jsonReq(`https://chat.test/api/admin/webinar-schedule/series/${SERIES_ID}`, "PATCH", {
        active: false,
      }),
      { params: Promise.resolve({ id: SERIES_ID }) },
    );
    expect(res.status).toBe(200);
    expect(capturedUpdate).not.toBeNull();
    expect(capturedUpdate!.active).toBe(false);
    expect(Date.parse(String(capturedUpdate!.updated_at))).toBeGreaterThanOrEqual(
      Date.parse(futureUpdatedAt) + 1000,
    );
  });

  it("returns 409 when cancelling a date that is already cancelled", async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === "chat_webinar_series") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: SERIES_ID, room_slug: "club", updated_at: "2026-12-01T12:00:00.000Z" },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: null,
              error: { code: "23505", message: "duplicate key value violates unique constraint" },
            }),
          }),
        }),
      };
    });

    const res = await createDate(
      jsonReq("https://chat.test/api/admin/webinar-schedule/dates", "POST", {
        kind: "cancelled",
        series_id: SERIES_ID,
        on_date: "2026-12-09",
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("already_cancelled");
  });

  it("deletes a series and returns 404 when missing", async () => {
    mocks.from.mockReturnValueOnce({
      delete: () => ({
        eq: () => ({
          select: async () => ({ data: [{ id: SERIES_ID }], error: null }),
        }),
      }),
    });
    const okRes = await deleteSeries(
      jsonReq(`https://chat.test/api/admin/webinar-schedule/series/${SERIES_ID}`, "DELETE"),
      { params: Promise.resolve({ id: SERIES_ID }) },
    );
    expect(okRes.status).toBe(200);

    mocks.from.mockReturnValueOnce({
      delete: () => ({
        eq: () => ({
          select: async () => ({ data: [], error: null }),
        }),
      }),
    });
    const missRes = await deleteSeries(
      jsonReq(`https://chat.test/api/admin/webinar-schedule/series/${SERIES_ID}`, "DELETE"),
      { params: Promise.resolve({ id: SERIES_ID }) },
    );
    expect(missRes.status).toBe(404);
    expect((await missRes.json()).error).toBe("not_found");
  });

  it("removes a cancelled date and bumps the parent series updated_at", async () => {
    let bumped = false;
    mocks.from.mockImplementation((table: string) => {
      if (table === "chat_webinar_dates") {
        return {
          delete: () => ({
            eq: () => ({
              select: async () => ({
                data: [{ id: DATE_ID, series_id: SERIES_ID, kind: "cancelled" }],
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { updated_at: "2026-12-01T12:00:00.000Z" },
              error: null,
            }),
          }),
        }),
        update: () => ({
          eq: async () => {
            bumped = true;
            return { data: null, error: null };
          },
        }),
      };
    });

    const res = await deleteDate(
      jsonReq(`https://chat.test/api/admin/webinar-schedule/dates/${DATE_ID}`, "DELETE"),
      { params: Promise.resolve({ id: DATE_ID }) },
    );
    expect(res.status).toBe(200);
    expect(bumped).toBe(true);
  });
});
