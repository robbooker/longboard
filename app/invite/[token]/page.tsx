import type { Metadata } from "next";
import { headers } from "next/headers";
import { bookerTitle } from "@/lib/bookerTitle";
import { requestHostFromHeaders, signInBrand } from "@/lib/chatBrand";
import InviteClaimClient from "./InviteClaimClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}): Promise<Metadata> {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return { title: brand === "robbooker" ? bookerTitle("Create password") : "Create password — Longboard" };
}

export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ next?: string }>;
}) {
  const { token } = await params;
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return <InviteClaimClient token={token} brand={brand} />;
}
