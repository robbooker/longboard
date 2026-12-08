import type { Metadata } from "next";
import { headers } from "next/headers";
import { bookerTitle } from "@/lib/bookerTitle";
import { requestHostFromHeaders, signInBrand } from "@/lib/chatBrand";
import ForgotPasswordClient from "./ForgotPasswordClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}): Promise<Metadata> {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return { title: brand === "robbooker" ? bookerTitle("Reset password") : "Reset password — Longboard" };
}

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const brand = signInBrand({ host: requestHostFromHeaders(await headers()), next });
  return <ForgotPasswordClient brand={brand} />;
}
