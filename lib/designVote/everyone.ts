import type { SupabaseClient } from "@supabase/supabase-js";
import { cachedFor, communityResults, type CommunityResults } from "./community";
import { designVoteContent, designVoteFlags } from "./flags";
import { readAllPicks } from "./store";

// "How everyone voted" as the public route hands it out: worked out from all the picks at most once
// a minute on each server, however many finished voters ask. So the public page cannot make the
// database do this work over and over.

export const COMMUNITY_CACHE_MS = 60_000;
let db: SupabaseClient | null = null;
const read = cachedFor<CommunityResults>(COMMUNITY_CACHE_MS, async () => communityResults(designVoteContent(), await readAllPicks(db as SupabaseClient), designVoteFlags().reveal));

export function everyoneResults(client: SupabaseClient): Promise<CommunityResults> {
  db = client;
  return read();
}
