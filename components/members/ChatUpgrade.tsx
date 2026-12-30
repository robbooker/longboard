"use client";
import Link from "next/link";
import type { ChatLook } from "@/lib/chatTheme";
import { BOTH_YEARLY_PRICES_LINE, INNER_CIRCLE_ON_TOP_LINE, YEARLY_RENEWAL_LINE } from "@/lib/members/clubPricing";
import type { UpgradeView } from "@/lib/members/upgrade";
import ChatIcon from "@/components/chat/ChatIcon";
import { useChatTheme } from "@/components/chat/room/useChatTheme";
import publicChatStyles from "@/components/chat/PublicChat.module.css";
import styles from "@/components/chat/ChatProductAccess.module.css";
import own from "./ChatUpgrade.module.css";

const CLUB_ROOM = "/chat?room=club";

/** The Inner Circle upgrade page (/chat/upgrade): the decision is made on the server (upgradeView). */
export default function ChatUpgrade({
  initialTheme,
  accountId,
  view,
  items,
}: {
  initialTheme: ChatLook | null;
  accountId: string;
  view: UpgradeView;
  items: { title: string; detail: string }[];
}) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  return (
    <main className={`${publicChatStyles.themeScope} ${styles.page}`} data-theme={theme} data-palette={palette}>
      <div className={styles.card} data-upgrade-state={view.state}>
        <p className={styles.back}>
          <Link href={CLUB_ROOM}>
            <ChatIcon name="back" size={14} /> Back to the Booker Stock Club
          </Link>
        </p>
        {view.state === "already" && (
          <>
            <h1>You&rsquo;re already in the Inner Circle</h1>
            <p className={styles.copy}>Everything in the Inner Circle is already on your account.</p>
            <div className={styles.actions}>
              <Link className={styles.primaryLink} href={CLUB_ROOM}>
                Go to the Booker Stock Club room <span aria-hidden="true">&rarr;</span>
              </Link>
            </div>
          </>
        )}
        {view.state === "sign_in" && (
          <>
            <h1>Sign in to upgrade</h1>
            <p className={styles.copy}>The Inner Circle is an upgrade for Booker Stock Club members. Sign in first, then upgrade from here.</p>
            <div className={styles.actions}>
              <a className={styles.primaryLink} href={view.emailSignInUrl}>
                Booker Stock Club: sign in with your email
              </a>
              <a className={styles.secondaryLink} href={view.signInUrl}>
                Sign in with your Rob Booker account
              </a>
            </div>
          </>
        )}
        {view.state === "join_first" && (
          <>
            <h1>Join the Booker Stock Club first</h1>
            <p className={styles.copy}>
              The Inner Circle is an upgrade for Booker Stock Club members. Join the Booker Stock Club, then come back here to upgrade.
            </p>
            {view.yearly && <p className={styles.copy}>{BOTH_YEARLY_PRICES_LINE}</p>}
            <div className={styles.actions}>
              <a className={styles.primaryLink} href={view.joinUrl}>
                Join the Booker Stock Club for {view.price}
              </a>
            </div>
            {view.yearly && <p className={own.price}>{YEARLY_RENEWAL_LINE}</p>}
          </>
        )}
        {view.state === "soon" && (
          <>
            <h1>The Inner Circle opens again soon</h1>
            <p className={styles.copy}>New prices start in January. The button to join will be back on this page shortly.</p>
          </>
        )}
        {view.state === "buy" && (
          <>
            <h1>Upgrade to the Inner Circle</h1>
            <p className={styles.copy}>Here&rsquo;s what you get as an Inner Circle member:</p>
            <ul className={own.items}>
              {items.map((item) => (
                <li key={item.title}>
                  <strong>{item.title}</strong> {item.detail}
                </li>
              ))}
            </ul>
            <p className={own.price}>
              {view.yearly ? (
                <>
                  <strong>{view.price}.</strong> {YEARLY_RENEWAL_LINE}
                </>
              ) : (
                <>
                  <strong>{view.price}. One time.</strong> No monthly fees. No annual renewal.
                </>
              )}
            </p>
            {view.yearly && <p className={styles.copy}>{INNER_CIRCLE_ON_TOP_LINE}</p>}
            <div className={styles.actions}>
              <a className={styles.primaryLink} href={view.buyUrl} data-upgrade-buy>
                Join the Inner Circle for {view.price} <span aria-hidden="true">&rarr;</span>
              </a>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
