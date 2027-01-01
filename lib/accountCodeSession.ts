import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

const AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

/** Supabase answered "try again", or did not answer: not the member's fault. */
export const passing = (error: { status?: number }) => !error.status || error.status === 429 || error.status >= 500;

/**
 * Turn a proven email into a Supabase session, written on `response` only. The caller sends that
 * response only on "ok"; on anything else its cookies go nowhere.
 *
 * The client is not given the browser's old session. It would refresh an expired one at the same
 * time, and the old answer could land after the new session and replace it.
 */
export async function openAccountSession(db: SupabaseClient, response: NextResponse, email: string, profileId: string) {
  const link = await db.auth.admin.generateLink({ type: "magiclink", email });
  const hash = link.data?.properties?.hashed_token;
  if (link.error || !hash) return { result: "unavailable" } as const;
  if (link.data.user?.id !== profileId) return { result: "refused" } as const;

  const written = new Set<string>();
  const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => [],
      setAll(all) {
        for (const { name, value, options } of all) {
          written.add(name);
          response.cookies.set(name, value, options);
        }
      },
    },
  });
  const undo = () => client.auth.signOut({ scope: "local" }).then(() => undefined, () => undefined);
  const { data, error } = await client.auth.verifyOtp({ token_hash: hash, type: "magiclink" });
  if (error) return { result: passing(error) ? "unavailable" : "refused" } as const;
  if (!data.session || data.user?.id !== profileId || data.session.user.id !== profileId) {
    await undo();
    return { result: "refused" } as const;
  }
  // A longer old session has more pieces than the new one: those left over go.
  for (const { name } of (await cookies()).getAll())
    if (AUTH_COOKIE.test(name) && !written.has(name)) response.cookies.set(name, "", { path: "/", maxAge: 0 });
  return { result: "ok", undo } as const;
}
