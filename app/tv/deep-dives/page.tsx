import TvVideoShow from "@/components/tv/TvVideoShow";
import { DEEP_DIVES_SHOW } from "@/content/tv/videoShows";
import { tvVideoShowMetadata } from "@/lib/tv/videoShowMetadata";
import { tvPageAccess } from "../access";
import TvGate from "../TvGate";

export const metadata = tvVideoShowMetadata(DEEP_DIVES_SHOW);

export default async function DeepDivesPage() {
  const access = await tvPageAccess();
  if (access !== "ok") return <TvGate signedIn={access === "not_member"} />;
  return <TvVideoShow path={DEEP_DIVES_SHOW.path} />;
}
