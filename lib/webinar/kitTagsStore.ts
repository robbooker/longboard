import type { SupabaseClient } from "@supabase/supabase-js";
import { loadClubPurchaseEmails, loadWebinarRegistrations } from "@/lib/webinar/adminStats";
import { isWebinarKitSegment, sanitizeKitError, type WebinarKitTagState, type WebinarKitTagStore } from "@/lib/webinar/kitTags";

const STATE_CHUNK_SIZE = 200;
const T = "webinar_kit_tags";
/** All club purchases, before and after the start: before = already a member, after = bought. */
const ALL_PURCHASES_SINCE = "1970-01-01T00:00:00.000Z";

type StateRow = {
  registration_id: string;
  segment: string | null;
  subscriber_synced_at: string | null;
  failures: number | null;
};

/**
 * webinar_kit_tags through the service-role client (supabase/migrations/20270108120000_webinar_kit_tags.sql).
 * Registrations and purchases are read with the admin page's own loaders, so "bought" here is
 * exactly the admin page's "bought" (counted from the webinar start instead of sign-up), and a
 * purchase before the start marks someone who was already a member.
 * Errors thrown are fixed codes, never row data.
 */
export function supabaseWebinarKitTagStore(db: SupabaseClient): WebinarKitTagStore {
  return {
    loadRegistrations: (slug) => loadWebinarRegistrations(db, slug),
    loadPurchases: () => loadClubPurchaseEmails(db, ALL_PURCHASES_SINCE),

    async loadStates(registrationIds) {
      const out: WebinarKitTagState[] = [];
      for (let i = 0; i < registrationIds.length; i += STATE_CHUNK_SIZE) {
        const chunk = registrationIds.slice(i, i + STATE_CHUNK_SIZE);
        const { data, error } = await db
          .from(T)
          .select("registration_id, segment, subscriber_synced_at, failures")
          .in("registration_id", chunk);
        if (error) throw new Error("kit_tags_read_failed");
        for (const row of (data ?? []) as StateRow[]) {
          out.push({
            registrationId: row.registration_id,
            segment: isWebinarKitSegment(row.segment) ? row.segment : null,
            subscriberSyncedAt: row.subscriber_synced_at,
            failures: typeof row.failures === "number" ? row.failures : 0,
          });
        }
      }
      return out;
    },

    async claim(registrationId, expectedSegment, claimId, nowIso) {
      const { data, error } = await db.rpc("webinar_kit_tag_claim", {
        p_registration_id: registrationId,
        p_expected_segment: expectedSegment,
        p_claim_id: claimId,
        p_now: nowIso,
      });
      if (error) throw new Error("kit_tags_claim_failed");
      return data === true;
    },

    async markSubscriberSynced(registrationId, claimId, nowIso) {
      const { error } = await db
        .from(T)
        .update({ subscriber_synced_at: nowIso })
        .eq("registration_id", registrationId)
        .eq("claim_id", claimId);
      if (error) throw new Error("kit_tags_mark_failed");
    },

    async finish(registrationId, claimId, segment, nowIso) {
      const { error } = await db
        .from(T)
        .update({
          segment,
          applied_at: nowIso,
          claim_id: null,
          claimed_at: null,
          failures: 0,
          last_error: null,
          last_error_at: null,
        })
        .eq("registration_id", registrationId)
        .eq("claim_id", claimId);
      if (error) throw new Error("kit_tags_finish_failed");
    },

    async fail(registrationId, claimId, errorCode, failures, nowIso) {
      const { error } = await db
        .from(T)
        .update({
          claim_id: null,
          claimed_at: null,
          failures: Math.min(1000, Math.max(0, failures)),
          last_error: sanitizeKitError(errorCode),
          last_error_at: nowIso,
        })
        .eq("registration_id", registrationId)
        .eq("claim_id", claimId);
      if (error) throw new Error("kit_tags_fail_failed");
    },

  };
}
