import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * How long the sign-in check may take for one request. It runs in front of every page and API
 * behind the middleware, and normally answers in well under a second, so 5 seconds means the
 * sign-in service or the database is not answering. (Left alone, the sign-in library keeps
 * retrying a token refresh for up to 30 seconds, and the request hung with it.)
 */
export const AUTH_CHECK_TIMEOUT_MS = 5_000;

type SignInCheck = {
  user: { id: string } | null;
  hasProfile: boolean;
  /**
   * True when we could not check (no answer in time, or the service failed), as opposed to a real
   * "not signed in" answer. It never comes with a user: a check that failed lets nobody in.
   */
  unavailable: boolean;
};
const COULD_NOT_CHECK: SignInCheck = { user: null, hasProfile: false, unavailable: true };

/** A sign-in error that means the service did not answer properly, not that the person is signed out. */
function serviceTrouble(error: { name?: string; status?: number } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.name === "AuthRetryableFetchError" ||
    error.name === "AuthUnknownError" ||
    (typeof error.status === "number" && error.status >= 500)
  );
}

export async function updateSession(request: NextRequest) {
  const supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          // Set on request so downstream handlers see refreshed tokens
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          // Set on the SAME response — never recreate it, or earlier
          // Set-Cookie headers get dropped on multi-call refreshes
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const check = async (): Promise<SignInCheck> => {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (!user?.id) return { user: null, hasProfile: false, unavailable: serviceTrouble(error) };

    // Confirm the user exists in the profiles table. RLS on profiles lets a
    // signed-in user read their own row, so this works without service role.
    const { data, error: profileError } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();
    // The profile could not be read at all: we could not check, so nobody is let in.
    if (profileError) return COULD_NOT_CHECK;
    return { user, hasProfile: !!data, unavailable: false };
  };

  // One time limit over the whole check. Running out of time, or the check throwing, is
  // "we could not check": never a signed-in answer.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    check().catch(() => COULD_NOT_CHECK),
    new Promise<SignInCheck>((resolve) => {
      timer = setTimeout(() => resolve(COULD_NOT_CHECK), AUTH_CHECK_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);

  return { ...result, supabaseResponse };
}
