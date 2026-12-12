"use client";

import styles from "./WebinarLanding.module.css";

/** Scrolls to the sign-up box and puts the cursor in the first field. */
export function scrollToRegister() {
  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const registerBox = document.getElementById("register");
  registerBox?.scrollIntoView({
    behavior: prefersReduced ? "auto" : "smooth",
    block: "center",
  });

  const firstNameInput = document.getElementById("webinar-first-name");
  if (firstNameInput instanceof HTMLElement) {
    firstNameInput.focus({ preventScroll: true });
  } else if (registerBox instanceof HTMLElement) {
    const statusBox = registerBox.querySelector<HTMLElement>("[tabindex='-1']");
    statusBox?.focus({ preventScroll: true });
  }
}

export default function ScrollToRegisterButton({
  label = "Save my free seat for Wednesday →",
  variant = "primary",
}: {
  label?: string;
  variant?: "primary" | "onDark";
}) {
  return (
    <button
      type="button"
      className={`${styles.ctaButton} ${variant === "onDark" ? styles.ctaOnDark : ""}`.trim()}
      onClick={scrollToRegister}
    >
      {label}
    </button>
  );
}
