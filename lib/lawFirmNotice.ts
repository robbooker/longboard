// Law firms' ads to investors ("If you suffered losses in X, contact us") arrive on the news wires as press
// releases. Rob, 28 December 2026: "Let's remove those law firm ads." They are left out when gainers news
// is saved (the desktop's read and the server's) and when any is shown (a stock's releases, the headline
// under an alert, the News Feed, the Producer's morning run), so the ones saved earlier are hidden too.
// Pure: two questions, used by several areas. isLawFirmNotice is for any headline, general market news
// included; isLawFirmRelease is for a stock's own press releases, where looser phrases are safe too.

/** The firms' names, and words only their ads use. A company's news about a lawsuit still gets through. */
const LAW_FIRM = /\b(bronstein, gewirtz|pomerantz l|rosen law|rosen, [^,]*(law firm|investor counsel|lawyers)|levi & korsinsky|suewallst|brodsky & smith|halper sadeh|faruqi & faruqi|glancy prongay|kirby mcinerney|bragar eagel|block & leviton|bfa law|sbs law|djs law|schall law|moore law pllc|kessler topaz|hagens berman|robbins (geller|llp)|grabar law|kaplan fox|johnson fistel|holzer & holzer|portnoy law|the gross law|scott\+scott|wolf (haldenstein|popper)|highful law|kahn swick|monteverde & associates|ademi (llp|& )|kuehn law|bernstein liebhard|berger montague|edelson lechtzin|rigrodsky|shareholders foundation|law offices of (frank r|howard g)|law offices? of .*(investor|shareholder|stockholder|securities|investigation of)|(if you|you['’]ve|you have|you) suffered (\w+ )?losses|if you lost money|lawsuit alert|(investors|shareholders|stockholders)( who lost money)? have (an )?opportunity to (lead|join) .*(lawsuit|investigation))/i;
/** Phrases that mark an ad among a stock's press releases, but that a market story could use as well. */
const RELEASE_PHRASES = /\b(lead plaintiff|have suffered losses|(investors|shareholders|stockholders) (with|who lost|who suffered) (\w+ )?(losses|money)|lost money on|who lost money|investor suit|sued for securities|insiders breach(ed)? their fiduciary duties)/i;
/** A company hiring someone: the verb and the few words after it (up to a dash, a comma or a colon), so a
 * firm it hired isn't read as the sender. "Appointed lead plaintiff" is the ads' own wording, not hiring. */
const HIRING = /\b(retain(s|ed)|retention of|hire(s|d)|engage(s|d|ment of)|select(s|ed)|tap(s|ped)|appoint(s|ed))(?!\s+lead plaintiff)(\s+(?![-–—]\s)[^\s:;,]+){1,5}/gi;
const plain = (title: string) => title.replace(/&(amp;)+/gi, "&").replace(HIRING, " ");

/** Whether any headline, from any source, is a law firm's ad to investors. */
export function isLawFirmNotice(title: string) {
  return LAW_FIRM.test(plain(title));
}

/** The same question about one of a stock's press releases. */
export function isLawFirmRelease(title: string) {
  const text = plain(title);
  return LAW_FIRM.test(text) || RELEASE_PHRASES.test(text);
}
