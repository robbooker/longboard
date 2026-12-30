import TvVideoShow from "@/components/tv/TvVideoShow";
import { CLOSING_BELL_SHOW } from "@/content/tv/videoShows";
import { tvVideoShowMetadata } from "@/lib/tv/videoShowMetadata";
import { tvPageAccess } from "../access";
import TvGate from "../TvGate";

export const metadata = tvVideoShowMetadata(CLOSING_BELL_SHOW);

export default async function ClosingBellPage() {
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvVideoShow path={CLOSING_BELL_SHOW.path} />;
}
