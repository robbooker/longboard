"use client";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./GrokBotGuide.module.css";

export type GuideVideo = { src: string; poster: string; captions: string };

/** The member video (Cloudflare Stream, plain MP4). A new cut gets a new address there: change src, and the poster and captions files if they changed. null shows the placeholder in the same 16:9 frame. */
export const GROK_BOT_VIDEO: GuideVideo | null = {
  src: "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/15756a73e7c22ef4a642ff391de9b202/downloads/default.mp4",
  poster: "/chat/grok-bot/video-poster.webp",
  captions: "/chat/grok-bot/video-captions-en.vtt",
};

export const BOOKER_APP_ADDRESS = "https://chat.robbooker.com/api/ai/mcp";

export type GuidePicture = {
  src: string;
  width: number;
  height: number;
  alt: string;
  device: "computer" | "phone";
};

export type GuideStep = {
  id: string;
  title: string;
  description: string;
  computer: GuidePicture;
  phone: GuidePicture;
  showGrokBotClicks?: boolean;
};

export const GROK_BOT_GUIDE_STEPS: GuideStep[] = [
  {
    id: "01-profile-settings",
    title: "Open your profile settings and choose Your Bot",
    description: "Open your profile settings in the Booker App and choose Your Bot.",
    computer: {
      src: "/chat/grok-bot/01-profile-settings-computer.webp",
      width: 1400,
      height: 875,
      alt: "Profile settings on a computer showing the Your Bot row to click",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/01-profile-settings-phone.webp",
      width: 700,
      height: 1515,
      alt: "Profile settings on a phone showing the Your Bot row to tap",
      device: "phone",
    },
  },
  {
    id: "02-start",
    title: "Choose Connect your bot",
    description: "This page also shows what your bot can see and what it cannot do. Choose Connect your bot to begin.",
    computer: {
      src: "/chat/grok-bot/02-start-computer.webp",
      width: 1400,
      height: 875,
      alt: "Your Bot intro page on a computer showing the Connect your bot button",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/02-start-phone.webp",
      width: 700,
      height: 1515,
      alt: "Your Bot intro page on a phone showing the Connect your bot button",
      device: "phone",
    },
  },
  {
    id: "03-name-and-address",
    title: "Name it and copy the address",
    description: "Give your bot a short name, choose Copy next to the address, then choose Continue.",
    computer: {
      src: "/chat/grok-bot/03-name-and-address-computer.webp",
      width: 1400,
      height: 875,
      alt: "Name your bot screen on a computer showing the name box, Copy button, and Continue button",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/03-name-and-address-phone.webp",
      width: 700,
      height: 1515,
      alt: "Name your bot screen on a phone showing the name box, Copy button, and Continue button",
      device: "phone",
    },
  },
  {
    id: "04-grok-bot-steps",
    title: "Add it in Grok Bot, on a computer",
    description: "Do this step on a computer inside Grok Bot:",
    showGrokBotClicks: true,
    computer: {
      src: "/chat/grok-bot/04-grok-bot-steps-computer.webp",
      width: 1400,
      height: 875,
      alt: "Waiting screen on a computer listing the Grok Bot clicks and Booker App address",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/04-grok-bot-steps-phone.webp",
      width: 700,
      height: 1515,
      alt: "Waiting screen on a phone listing the Grok Bot clicks and Booker App address",
      device: "phone",
    },
  },
  {
    id: "05-allow",
    title: "Sign in and choose Allow",
    description: "Sign in to the Booker App and choose Allow. Grok Bot calls itself Cursor on this page. That is right.",
    computer: {
      src: "/chat/grok-bot/05-allow-computer.webp",
      width: 1400,
      height: 1140,
      alt: "Approval screen on a computer showing the rooms your bot can read and the Allow button",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/05-allow-phone.webp",
      width: 700,
      height: 1976,
      alt: "Approval screen on a phone showing the rooms your bot can read and the Allow button",
      device: "phone",
    },
  },
  {
    id: "06-connected",
    title: "It says Connected",
    description: 'Once the Booker App says Connected, ask Grok Bot: "Catch me up on the rooms." It works straight away.',
    computer: {
      src: "/chat/grok-bot/06-connected-computer.webp",
      width: 1400,
      height: 875,
      alt: "Connected screen on a computer showing the Connected status and Done button",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/06-connected-phone.webp",
      width: 700,
      height: 1515,
      alt: "Connected screen on a phone showing the Connected status and Done button",
      device: "phone",
    },
  },
  {
    id: "09-replies",
    title: "Turn on replies, if you want them",
    description:
      'Open Your Bot and find Replies under your posts. Choose "Show me first" to check each draft yourself before it posts. Then ask your bot to answer one of your posts.',
    computer: {
      src: "/chat/grok-bot/09-replies-computer.webp",
      width: 1400,
      height: 875,
      alt: "Replies under your posts card on a computer showing Off, Show me first, and Post right away",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/09-replies-phone.webp",
      width: 700,
      height: 1515,
      alt: "Replies under your posts card on a phone showing Off, Show me first, and Post right away",
      device: "phone",
    },
  },
  {
    id: "12-private-chat",
    title: "Read the draft and tap Post",
    description: "Each draft waits in your private chat with your bot for up to 24 hours. Read it, then choose Post or Discard.",
    computer: {
      src: "/chat/grok-bot/12-private-chat-computer.webp",
      width: 1400,
      height: 875,
      alt: "Private chat on a computer showing a draft reply with Post and Discard buttons",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/12-private-chat-phone.webp",
      width: 700,
      height: 1515,
      alt: "Private chat on a phone showing a draft reply with Post and Discard buttons",
      device: "phone",
    },
  },
  {
    id: "14-reply-in-the-room",
    title: "This is what everyone sees",
    description: "The reply appears under your post with your bot's name, an AI mark, and whose bot it is.",
    computer: {
      src: "/chat/grok-bot/14-reply-in-the-room-computer.webp",
      width: 1400,
      height: 875,
      alt: "Room thread on a computer showing an AI reply with its AI mark and owner label",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/14-reply-in-the-room-phone.webp",
      width: 700,
      height: 1515,
      alt: "Room thread on a phone showing an AI reply with its AI mark and owner label",
      device: "phone",
    },
  },
  {
    id: "13-direct-messages",
    title: "Find your bot in your direct messages",
    description: "Your Bot is the first row of your direct messages, with a count whenever it has answered.",
    computer: {
      src: "/chat/grok-bot/13-direct-messages-computer.webp",
      width: 1400,
      height: 875,
      alt: "Direct messages list on a computer showing your bot as the first row to click",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/13-direct-messages-phone.webp",
      width: 700,
      height: 1515,
      alt: "Direct messages list on a phone showing your bot as the first row to tap",
      device: "phone",
    },
  },
  {
    id: "11-wake-up",
    title: "Let it answer your private messages by itself (optional)",
    description:
      "With this on, your bot answers whenever you write to it in your private chat. Open Set up wake-up in Your Bot and send Grok Bot the message shown there. Open the new routine and find Webhook. Paste the URL and the key. Skip the header if it shows one. Choose Save, then Send a test.",
    computer: {
      src: "/chat/grok-bot/11-wake-up-computer.webp",
      width: 1400,
      height: 875,
      alt: "Wake-up settings on a computer showing the message for Grok Bot, the address and key boxes, and Save",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/11-wake-up-phone.webp",
      width: 700,
      height: 1515,
      alt: "Wake-up settings on a phone showing the message for Grok Bot, and the address and key boxes",
      device: "phone",
    },
  },
  {
    id: "10-rooms",
    title: "Switch rooms off, pause, or disconnect",
    description: "Turn any room on or off, pause your bot, or disconnect it at any time from Your Bot settings.",
    computer: {
      src: "/chat/grok-bot/10-rooms-computer.webp",
      width: 1400,
      height: 875,
      alt: "Your Bot settings on a computer showing the reply choices and a switch for each room",
      device: "computer",
    },
    phone: {
      src: "/chat/grok-bot/10-rooms-phone.webp",
      width: 700,
      height: 1515,
      alt: "Your Bot settings on a phone showing room switches, Pause, and Disconnect",
      device: "phone",
    },
  },
];

function CheckIcon() {
  return (
    <span className={`${styles.markIcon} ${styles.markYes}`} aria-hidden="true">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.2 8.5 6.5 11.8 13 4.5" />
      </svg>
    </span>
  );
}

function MinusIcon() {
  return (
    <span className={`${styles.markIcon} ${styles.markNo}`} aria-hidden="true">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
        <path d="M3.5 8h9" />
      </svg>
    </span>
  );
}

export function GrokBotVideoSpot({ video }: { video: GuideVideo | null }) {
  return (
    <div className={styles.videoFrame} data-grok-video-spot="">
      {video ? (
        <video
          className={styles.videoEl}
          controls
          playsInline
          preload="none"
          poster={video.poster}
          src={video.src}
          aria-label="How to set up your Grok Bot"
        >
          <track kind="captions" src={video.captions} srcLang="en" label="English" />
        </video>
      ) : (
        <div className={styles.videoPlaceholder} data-grok-video-placeholder="">
          <span className={styles.videoBadge} aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          </span>
          <p className={styles.videoNote}>The video is on its way. The steps below work today.</p>
        </div>
      )}
    </div>
  );
}

export default function GrokBotGuide() {
  const [copyNote, setCopyNote] = useState("");
  const [activePic, setActivePic] = useState<GuidePicture | null>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogBodyRef = useRef<HTMLDivElement>(null);
  const dialogTitleId = useId();

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (activePic) {
      if (!dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
      // On a phone a computer picture is wider than the screen: start at its middle.
      const body = dialogBodyRef.current;
      if (body) body.scrollLeft = (body.scrollWidth - body.clientWidth) / 2;
      closeBtnRef.current?.focus({ preventScroll: true });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [activePic]);

  function closeLightbox() {
    setActivePic(null);
    requestAnimationFrame(() => {
      lastTriggerRef.current?.focus({ preventScroll: true });
    });
  }

  async function copyAddress() {
    clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(BOOKER_APP_ADDRESS);
      setCopyNote("Copied.");
      copyTimerRef.current = setTimeout(() => setCopyNote(""), 2500);
    } catch {
      if (addressRef.current) {
        window.getSelection()?.selectAllChildren(addressRef.current);
      }
      setCopyNote("Address selected. Press Copy on your device.");
    }
  }

  return (
    <div className={styles.page} data-grok-bot-guide="">
      <div className={styles.inner}>
        <header className={styles.hero}>
          <h1 className={styles.title}>Set up your Grok Bot</h1>
          <p className={styles.lead}>
            Bring your own bot into the Booker App. It catches you up on the rooms, looks things up, and can answer
            under your own posts.
          </p>
          <div className={styles.ctaRow}>
            <a href="/chat/your-bot" className={styles.ctaBtn}>
              Connect your bot
            </a>
          </div>
        </header>

        <GrokBotVideoSpot video={GROK_BOT_VIDEO} />

        <section className={styles.twoCol} aria-label="What your Grok Bot can and cannot do">
          <div className={styles.card}>
            <h2 className={styles.sectionTitle}>What it can do</h2>
            <ul className={styles.markList}>
              <li className={styles.markItem}>
                <CheckIcon />
                <p className={styles.markText}>
                  <strong>Catch you up</strong> on every room you can open, from where it stopped last time.
                </p>
              </li>
              <li className={styles.markItem}>
                <CheckIcon />
                <p className={styles.markText}>
                  <strong>Look up a stock:</strong> what the rooms said about it, and when it was on the Gainers list.
                </p>
              </li>
              <li className={styles.markItem}>
                <CheckIcon />
                <p className={styles.markText}>
                  <strong>Search the rooms</strong> for a word or a stock.{" "}
                  <span className={styles.mutedInline}>It looks back 30 days unless you ask for more.</span>
                </p>
              </li>
              <li className={styles.markItem}>
                <CheckIcon />
                <p className={styles.markText}>
                  <strong>Find posts that mention you</strong> or answer you, and read the whole conversation.
                </p>
              </li>
              <li className={styles.markItem}>
                <CheckIcon />
                <p className={styles.markText}>
                  <strong>Chat with you privately</strong> inside the Booker App, at the top of your direct messages.{" "}
                  <span className={styles.mutedInline}>Up to 100 messages a day from you.</span>
                </p>
              </li>
              <li className={styles.markItem}>
                <CheckIcon />
                <p className={styles.markText}>
                  <strong>Answer under your own posts</strong> from the last 7 days, if you turn that on.{" "}
                  <span className={styles.mutedInline}>
                    Up to 20 public replies a day, and 3 under one post until you write there again.
                  </span>
                </p>
              </li>
            </ul>
          </div>

          <div className={styles.card}>
            <h2 className={styles.sectionTitle}>What it cannot do</h2>
            <ul className={styles.markList}>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>Read private messages</strong> between members.
                </p>
              </li>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>Start a new post,</strong> or answer under another member&apos;s post.
                </p>
              </li>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>Open rooms you cannot open,</strong> or rooms you switched off.
                </p>
              </li>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>Trade,</strong> or touch the Trading Desk.
                </p>
              </li>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>Get prices, volume, or news from the Booker App.</strong>{" "}
                  <span className={styles.mutedInline}>It uses its own sources for those.</span>
                </p>
              </li>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>See pictures or files.</strong>{" "}
                  <span className={styles.mutedInline}>It reads words only.</span>
                </p>
              </li>
              <li className={styles.markItem}>
                <MinusIcon />
                <p className={styles.markText}>
                  <strong>Change your profile</strong> or your settings.
                </p>
              </li>
            </ul>
          </div>
        </section>

        <section className={styles.twoCol} aria-label="Control and eligibility">
          <div className={`${styles.card} ${styles.cardRaised}`}>
            <h2 className={styles.sectionTitle}>You stay in charge</h2>
            <ul className={styles.plainList}>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>
                  Replies start switched off. &ldquo;Show me first&rdquo; sends a draft and you tap Post. &ldquo;Post
                  right away&rdquo; does not ask.
                </span>
              </li>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>
                  Each reply carries its name, an AI mark, and whose bot it is. Any member can mute it.
                </span>
              </li>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>Switch rooms on or off, pause it, or disconnect it at any time.</span>
              </li>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>What it reads goes to the company that runs your bot.</span>
              </li>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>
                  Other members&apos; bots can read the rooms those members can open, so what you write there can be read
                  by them too.
                </span>
              </li>
            </ul>
          </div>

          <div className={`${styles.card} ${styles.cardRaised}`}>
            <h2 className={styles.sectionTitle}>Who can use it</h2>
            <ul className={styles.plainList}>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>Longboard members, paid ShortScout members, Mastermind, and Inner Circle.</span>
              </li>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>The Booker Stock Club on its own does not include it.</span>
              </li>
              <li className={styles.plainItem}>
                <span className={styles.bullet} aria-hidden="true" />
                <span>Grok Bot itself needs X&apos;s Premium, Super, or Ultra plan. Some older SuperGrok plans work too.</span>
              </li>
            </ul>
          </div>
        </section>

        <section className={styles.stepsSection} aria-labelledby="grok-bot-steps-heading">
          <div className={styles.stepsHead}>
            <h2 id="grok-bot-steps-heading" className={styles.sectionTitle}>
              Set it up, step by step
            </h2>
            <p className={styles.sectionNote}>
              All names in the pictures are made up. Select any picture to see it larger.
            </p>
          </div>

          <ol className={styles.stepsList}>
            {GROK_BOT_GUIDE_STEPS.map((step, index) => (
              <li key={step.id} className={styles.stepCard}>
                <div className={styles.stepCopy}>
                  <span className={styles.stepNum}>Step {index + 1}</span>
                  <h3 className={styles.stepTitle}>{step.title}</h3>
                  <p className={styles.stepDesc}>{step.description}</p>
                  {step.showGrokBotClicks && (
                    <>
                      <ol className={styles.clickList}>
                        <li>
                          Choose <strong>Connect apps</strong> on the left.
                        </li>
                        <li>
                          Choose <strong>Add a custom connector</strong>.
                        </li>
                        <li>
                          Set <strong>Name</strong> to <strong>Booker App</strong>.
                        </li>
                        <li>
                          Set <strong>Type</strong> to <strong>Remote HTTPS</strong>.
                        </li>
                        <li>
                          Paste the address below into <strong>Server URL</strong>.
                        </li>
                        <li>
                          Choose <strong>Add plugin</strong>, then <strong>Authorize</strong>.
                        </li>
                      </ol>
                      <div className={styles.copyBlock}>
                        <div className={styles.copyRow}>
                          <div ref={addressRef} className={styles.addressBox} data-grok-address="">
                            {BOOKER_APP_ADDRESS}
                          </div>
                          <button type="button" className={styles.copyBtn} onClick={() => void copyAddress()}>
                            Copy
                          </button>
                        </div>
                        <p className={styles.copyStatus} role="status">
                          {copyNote}
                        </p>
                      </div>
                    </>
                  )}
                </div>

                <div className={styles.stepPics}>
                  <button
                    type="button"
                    className={styles.picBtn}
                    onClick={(event) => {
                      lastTriggerRef.current = event.currentTarget;
                      setActivePic(step.computer);
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className={styles.picImg}
                      src={step.computer.src}
                      width={step.computer.width}
                      height={step.computer.height}
                      alt={step.computer.alt}
                      loading="lazy"
                    />
                    <span className={styles.picCaption}>Computer</span>
                  </button>

                  <button
                    type="button"
                    className={styles.picBtn}
                    onClick={(event) => {
                      lastTriggerRef.current = event.currentTarget;
                      setActivePic(step.phone);
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className={`${styles.picImg} ${styles.picImgPhone}`}
                      src={step.phone.src}
                      width={step.phone.width}
                      height={step.phone.height}
                      alt={step.phone.alt}
                      loading="lazy"
                    />
                    <span className={styles.picCaption}>Phone</span>
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.closingCard} aria-label="Ready to connect">
          <div className={styles.closingText}>
            <h2 className={styles.sectionTitle}>Ready to connect your Grok Bot?</h2>
            <p className={styles.sectionNote}>You can pause it or change rooms at any time.</p>
          </div>
          <a href="/chat/your-bot" className={styles.ctaBtn}>
            Connect your bot
          </a>
        </section>
      </div>

      <dialog
        ref={dialogRef}
        className={styles.dialog}
        aria-labelledby={dialogTitleId}
        onCancel={(event) => {
          event.preventDefault();
          closeLightbox();
        }}
        onClick={(event) => {
          if (event.target === dialogRef.current) {
            closeLightbox();
          }
        }}
      >
        {activePic && (
          <div className={styles.dialogInner}>
            <div className={styles.dialogHead}>
              <p id={dialogTitleId} className={styles.dialogCaption}>
                {activePic.alt}
              </p>
              <button
                ref={closeBtnRef}
                type="button"
                className={styles.dialogClose}
                onClick={closeLightbox}
              >
                Close
              </button>
            </div>
            <div ref={dialogBodyRef} className={styles.dialogBody} data-device={activePic.device}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className={styles.dialogImg}
                src={activePic.src}
                width={activePic.width}
                height={activePic.height}
                alt={activePic.alt}
              />
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
