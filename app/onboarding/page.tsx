import type { Metadata } from "next";
import { headers } from "next/headers";
import { bookerTitle } from "@/lib/bookerTitle";
import { requestHostFromHeaders, signInBrand } from "@/lib/chatBrand";
import OnboardingClient from "./OnboardingClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}): Promise<Metadata> {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return { title: brand === "robbooker" ? bookerTitle("Account setup") : "Account setup — Longboard" };
}

/** The Supabase invite / password-reset redirect delivers auth tokens in the
 *  URL hash fragment, which only the browser sees. So the server component
 *  stays thin — the client component handles token consumption via the
 *  browser Supabase client's auto-exchange behavior. */
export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return <OnboardingClient brand={brand} />;
}
