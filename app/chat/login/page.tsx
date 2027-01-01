import { oneSignInEnabled } from "@/lib/accountCodeSignIn";
import OneSignIn from "@/components/login/OneSignIn";
import type { Metadata } from "next";
import { bookerTitle } from "@/lib/bookerTitle";
import { parseChatRoom } from "@/lib/publicChat";
import { chatLoginPageQuery, chatPageReturnPath, innerCircleReturnPath, parseJoinStage } from "@/lib/chatLoginPage";
import { CHAT_SUPPORT_EMAIL } from "@/lib/chatBrand";
import { parseMarketReturnPath } from "@/lib/marketMemberPage";
import Link from "next/link";
import { chatLoginFonts } from "@/components/login/chatLoginFonts";
import styles from "@/components/login/ChatLogin.module.css";

export const metadata: Metadata = {
  title: bookerTitle("Sign in"),
};

export default async function ChatLogin({
  searchParams,
}: {
  searchParams: Promise<{ room?: string; popout?: string; stage?: string; page?: string | string[]; from?: string | string[] }>;
}) {
  const params = await searchParams;
  const room = parseChatRoom(params.room) ?? "main";
  const query = `room=${room}${params.popout === "1" ? "&popout=1" : ""}${params.stage === "1" ? "&stage=1" : ""}${chatLoginPageQuery(params.page)}`;
  // A signed-out visitor to a members-only market page (lib/marketMemberPage.ts): the Rob Booker
  // account sign-in takes them back to it. Only that page's own plain address is accepted.
  const marketReturn = parseMarketReturnPath(params.from);
  // The BSC Inner Circle room is the club's: its members sign in with the club email.
  const innerCircleFirst = room === "bsc-inner-circle";
  // The club's email sign-in returns to the same page or room (its own allow-list: parseJoinNext).
  const clubReturn = chatPageReturnPath(params.page) ?? innerCircleReturnPath(room, params.stage);
  const rockwellFirst = room === "rockwell" || room === "rockwell-announcements";
  const rockwellStage = room === "rockwell" && parseJoinStage(params.stage);
  const icFirst = room === "ic-chat" || room === "ic-webinar" || room === "ic-announcements" || room === "short-selling-news";
  const icStage = (room === "ic-chat" || room === "ic-webinar") && parseJoinStage(params.stage);
  const webinarFirst = room === "public-webinar";
  const webinarStage = room === "public-webinar" && parseJoinStage(params.stage);
  if (oneSignInEnabled()) {
    const hasChatTarget =
      // Every signed-out visit to /chat arrives here with the main room, which is not a choice.
      (params.room && params.room !== "main" && parseChatRoom(params.room)) ||
      params.popout === "1" ||
      params.stage === "1" ||
      chatLoginPageQuery(params.page);
    const next = marketReturn ?? `/chat?${query}`;
    return (
      <div className={`${styles.page} ${chatLoginFonts}`}>
        <OneSignIn
          destination={marketReturn || hasChatTarget ? next : null}
          passwordHref={`/login?next=${encodeURIComponent(next)}`}
          scoutHref={`/api/chat/login/start?${query}`}
          webinarFirst={webinarFirst}
          webinarHref={webinarStage ? "/join/webinar?stage=1" : "/join/webinar"}
        />
      </div>
    );
  }
  const clubOption = (
    <a className={innerCircleFirst ? styles.option : `${styles.option} ${styles.secondary}`} href={clubReturn ? `/join/club?next=${encodeURIComponent(clubReturn)}` : "/join/club"}>
      <span className={styles.optionTop}>
        <strong>Booker Stock Club</strong>
        <span aria-hidden="true">↗</span>
      </span>
      <span className={styles.optionDetail}>Gainers · club members</span>
      <span className={styles.optionAction}>
        Sign in with your email <span aria-hidden="true">→</span>
      </span>
    </a>
  );
  const rockwellOption = (
    <a className={rockwellFirst ? styles.option : `${styles.option} ${styles.secondary}`} href={rockwellStage ? "/join/rockwell?stage=1" : "/join/rockwell"}>
      <span className={styles.optionTop}>
        <strong>Rockwell Team</strong>
        <span aria-hidden="true">↗</span>
      </span>
      <span className={styles.optionDetail}>Team members · sign in with your email</span>
      <span className={styles.optionAction}>
        Sign in with your email <span aria-hidden="true">→</span>
      </span>
    </a>
  );
  const icOption = (
    <a className={icFirst ? styles.option : `${styles.option} ${styles.secondary}`} href={icStage ? "/join/ic?room=ic-webinar&stage=1" : "/join/ic"}>
      <span className={styles.optionTop}>
        <strong>IC Short Sellers</strong>
        <span aria-hidden="true">↗</span>
      </span>
      <span className={styles.optionDetail}>Inner Circle members · sign in with your email</span>
      <span className={styles.optionAction}>
        Sign in with your email <span aria-hidden="true">→</span>
      </span>
    </a>
  );
  const webinarOption = (
    <a className={webinarFirst ? styles.option : `${styles.option} ${styles.secondary}`} href={webinarStage ? "/join/webinar?stage=1" : "/join/webinar"}>
      <span className={styles.optionTop}>
        <strong>Just here for a webinar?</strong>
        <span aria-hidden="true">↗</span>
      </span>
      <span className={styles.optionDetail}>Public Webinar · sign in with your name and email</span>
      <span className={styles.optionAction}>
        Join the webinar <span aria-hidden="true">→</span>
      </span>
    </a>
  );
  return (
    <div className={`${styles.page} ${chatLoginFonts}`}>
      <header className={styles.header}>
        <Link href="/" className={styles.wordmark}>
          <span aria-hidden="true" className={styles.mark}>
            RB
          </span>
          <span>
            ROB BOOKER <span className={styles.accent}>CHAT</span>
          </span>
        </Link>
        <span className={styles.headerNote}>THE COMMUNITY</span>
      </header>
      <main className={styles.main}>
        <section className={styles.intro} aria-labelledby="chat-login-title">
          <p className={styles.eyebrow}>GOOD COMPANY. BETTER CONVERSATIONS.</p>
          <h1 id="chat-login-title">
            YOUR PEOPLE.
            <br />
            YOUR MARKETS.
            <br />
            <span>YOUR CHAT.</span>
          </h1>
          <p className={styles.description}>
            Talk markets, share ideas, and stay connected with your community.
          </p>
          <div className={styles.rooms} aria-label="Chat communities">
            <span>LB</span>
            <span>SOCIAL</span>
            <span>SS</span>
          </div>
        </section>
        <section className={styles.choices} aria-labelledby="membership-title">
          <p className={styles.eyebrow}>MEMBER ACCESS</p>
          <h2 id="membership-title">Sign in to chat.</h2>
          <p className={styles.subheading}>Choose your membership to get started.</p>
          {innerCircleFirst && clubOption}
          {webinarFirst && webinarOption}
          {rockwellFirst && rockwellOption}
          {icFirst && icOption}
          <Link className={styles.option} href={`/login?next=${encodeURIComponent(marketReturn ?? `/chat?${query}`)}`}>
            <span className={styles.optionTop}>
              <strong>Rob Booker account</strong>
              <span aria-hidden="true">↗</span>
            </span>
            <span className={styles.optionDetail}>Access to LB + SOCIAL</span>
            <span className={styles.optionAction}>
              Sign in with your Rob Booker account <span aria-hidden="true">→</span>
            </span>
          </Link>
          <a className={`${styles.option} ${styles.secondary}`} href={`/api/chat/login/start?${query}`}>
            <span className={styles.optionTop}>
              <strong>ShortScout account</strong>
              <span aria-hidden="true">↗</span>
            </span>
            <span className={styles.optionDetail}>Mastermind · SS + SOCIAL; other paid tiers · SOCIAL</span>
            <span className={styles.optionAction}>
              Sign in with your ShortScout account <span aria-hidden="true">→</span>
            </span>
          </a>
          {!innerCircleFirst && clubOption}
          {!rockwellFirst && rockwellOption}
          {!icFirst && icOption}
          {!webinarFirst && webinarOption}
          <p className={styles.linkNote}>
            <strong>Have both?</strong> Sign in with your Rob Booker account first, then connect your ShortScout account from the chat menu.
          </p>
        </section>
      </main>
      <footer className={styles.footer}>
        <span>ROB BOOKER CHAT · A PLACE TO CONNECT</span>
        <a href={`mailto:${CHAT_SUPPORT_EMAIL}`}>Need a hand? ↗</a>
      </footer>
    </div>
  );
}
