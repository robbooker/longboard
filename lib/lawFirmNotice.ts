// Law firms' ads to investors ("If you suffered losses in X, contact us") arrive on the news wires as press
// releases. Rob, 28 December 2026: "Let's remove those law firm ads." They are left out when gainers news
// is saved (the desktop's read and the server's) and when any is shown (a stock's releases, the headline
// under an alert, the News Feed, the Producer's morning run), so the ones saved earlier are hidden too.
// Pure: one pattern and one question, used by several areas.

/**
 * Law firms' notices to investors, by the firms' names and stock phrases. Kept narrow so a company's own
 * news about a lawsuit, an investigation or the law firm it hired still gets through.
 */
const LAW_FIRM = /\b(bronstein, gewirtz|pomerantz l|rosen law|rosen, [^,]*(law firm|investor counsel|lawyers)|levi & korsinsky|suewallst|brodsky & smith|halper sadeh|faruqi & faruqi|glancy prongay|kirby mcinerney|bragar eagel|block & leviton|bfa law|sbs law|djs law|schall law|moore law pllc|kessler topaz|hagens berman|robbins (geller|llp)|grabar law|kaplan fox|johnson fistel|holzer & holzer|portnoy law|the gross law|scott\+scott|wolf (haldenstein|popper)|highful law|kahn swick|monteverde & associates|ademi (llp|& )|kuehn law|bernstein liebhard|berger montague|edelson lechtzin|rigrodsky|shareholders foundation|law offices? of .*(investor|shareholder|stockholder|securities|investigation of)|lead plaintiff|(have|you|you['’]ve) suffered losses|(investors|shareholders|stockholders) (with|who lost|who suffered) (\w+ )?(losses|money)|lost money on|who lost money|if you lost money|investor suit|lawsuit alert|sued for securities|investors have opportunity to (lead|join) .*(lawsuit|investigation))/i;
/** A company hiring someone: the verb and the few words after it, so a firm it hired isn't read as the sender. */
const HIRING = /\b(retain(s|ed)|hire(s|d)|engage(s|d|ment of))(\s+[^\s:]+){1,5}/gi;
export function isLawFirmNotice(title: string) {
  return LAW_FIRM.test(title.replace(/&(amp;)+/gi, "&").replace(HIRING, " "));
}
