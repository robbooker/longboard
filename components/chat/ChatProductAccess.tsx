"use client";
import Link from "next/link";
import type { ChatLook } from "@/lib/chatTheme";
import type { ProductAccessContactEntry } from "@/lib/chatProductAccess";
import ChatIcon from "./ChatIcon";
import { useChatTheme } from "./room/useChatTheme";
import publicChatStyles from "./PublicChat.module.css";
import styles from "./ChatProductAccess.module.css";

export default function ChatProductAccess({
  initialTheme,
  accountId,
  heading,
  productName,
  contact,
  connectShortScoutHref = null,
}: {
  initialTheme: ChatLook | null;
  accountId: string;
  heading: string;
  productName: string | null;
  contact: ProductAccessContactEntry;
  connectShortScoutHref?: string | null;
}) {
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const subject = encodeURIComponent(productName ? `Access to ${productName}` : "Chat room access");
  const mailHref = `mailto:${contact.email}?subject=${subject}`;
  return (
    <main
      className={`${publicChatStyles.themeScope} ${styles.page}`}
      data-theme={theme}
      data-palette={palette}
    >
      <div className={styles.card} data-product-access-card>
        <p className={styles.back}>
          <Link href="/chat">
            <ChatIcon name="back" size={14} /> Back to chat
          </Link>
        </p>

        <div className={styles.titleRow}>
          <span className={styles.lockBadge} aria-hidden="true">
            <ChatIcon name="lock" size={20} />
          </span>
          <h1>{heading}</h1>
        </div>

        {connectShortScoutHref && (
          <div className={styles.connectBox} data-connect-shortscout="true">
            <p className={styles.connectCopy}>
              Already a ShortScout Mastermind member? Connect your ShortScout account and these rooms open.
            </p>
            <a className={styles.connectBtn} href={connectShortScoutHref} data-connect-shortscout-link="true">
              <ChatIcon name="link" size={16} /> Connect ShortScout
            </a>
          </div>
        )}

        <p className={styles.copy}>
          {productName
            ? `Your account doesn\u2019t include ${productName} yet. Reach out to our team and we\u2019ll help get your access set up.`
            : "Your account doesn\u2019t include these rooms yet. Reach out to our team and we\u2019ll help get your access set up."}
        </p>

        <div className={styles.contact} data-access-contact>
          <span className={styles.contactName}>{contact.name}</span>
          <a className={styles.contactLink} href={mailHref}>
            {contact.email}
          </a>
          {contact.phone && (
            <a className={styles.contactLink} href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}>
              {contact.phone}
            </a>
          )}
          {contact.url && (
            <a className={styles.contactLink} href={contact.url} target="_blank" rel="noopener noreferrer">
              {contact.url}
            </a>
          )}
        </div>

        <div className={styles.actions}>
          <a className={styles.primaryLink} href={mailHref}>
            <ChatIcon name="mail" size={16} /> Email {contact.name}
          </a>
          <Link className={styles.secondaryLink} href="/chat">
            Back to chat
          </Link>
        </div>
      </div>
    </main>
  );
}
