import { redirect } from "next/navigation";

/** The first address of Your Bot. The page itself makes every check. */
export default async function OldYourBotPage({ searchParams }: { searchParams: Promise<{ wake?: string }> }) {
  redirect((await searchParams).wake ? "/chat/your-bot?wake=1" : "/chat/your-bot");
}
