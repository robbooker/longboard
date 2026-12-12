"use client";

import styles from "./WebinarLanding.module.css";

export default function ScrollToRegisterButton() {
  const handleClick = () => {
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
  };

  return (
    <button type="button" className={styles.ctaButton} onClick={handleClick}>
      Save my free seat for Wednesday →
    </button>
  );
}
