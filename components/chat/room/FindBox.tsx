"use client";

import { TourLauncher } from "../tour/useTour";
import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { chatFind, type FindItem, type FindOption } from "@/lib/chatFind";
import ChatIcon from "../ChatIcon";
import styles from "../PublicChat.module.css";

export type FindActions = {
  onFindSearch: (query: string) => void;
  onAsk?: (text: string, trigger: HTMLInputElement) => void;
};

export default function FindBox({ items, onFindSearch, onAsk }: FindActions & { items: FindItem[] }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [index, setIndex] = useState<number | null>(null);
  const launchTour = useContext(TourLauncher);
  const match = launchTour && text.trim().toLowerCase() === "tour";
  const { options, initial } = chatFind(text, match ? [
    { label: "Take the tour", hint: "", select: () => launchTour(input.current ?? undefined) }, ...items,
  ] : items, !!onAsk);
  const open = focused && options.length > 0;
  const active = index !== null && index < options.length ? index : initial;

  // The visual viewport shrinks as the keyboard appears. Scroll only the results.
  useLayoutEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const box = list.current;
      if (!box) return;
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      box.style.maxHeight = Math.max(0, bottom - box.getBoundingClientRect().top - 10) + "px";
      const row = box.children[active] as HTMLElement;
      if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
      else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
        box.scrollTop = Math.min(row.offsetTop, row.offsetTop + row.offsetHeight - box.clientHeight);
    };
    measure();
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    return () => {
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [active, open, text]);

  function choose(option: FindOption, keyboard = false) {
    const field = input.current;
    if (!field) return;
    setText("");
    setIndex(null);
    if (!keyboard || option.kind !== "name") field.blur();
    if (option.kind === "name") option.item.select(keyboard);
    else if (option.kind === "search") onFindSearch(option.query);
    else onAsk?.(option.query, field);
  }

  return (
    <div className={styles.findBox}>
      <ChatIcon name="search" size={15} />
      <input
        data-tour="find"
        ref={input}
        role="combobox"
        aria-label="Find a room or ask a question"
        placeholder="Find a room or ask a question"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        autoComplete="off"
        maxLength={200}
        value={text}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); setIndex(null); }}
        onChange={(event) => { setText(event.target.value); setIndex(null); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && text.length > 0) {
            event.preventDefault();
            event.stopPropagation();
            setText("");
            setIndex(null);
          } else if (open && ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Enter") choose(options[active], true);
            else setIndex((active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
          }
        }}
      />
      {/* Drawn only while open: a closed, empty list would still be the page's first listbox, ahead of
          the composer's mention list, for assistive technology and for anything that looks one up. */}
      {open && <div ref={list} id={id} role="listbox" aria-label="Find results" className={styles.findResults}>
        {options.map((option, i) => (
          <div
            key={i}
            id={`${id}-${i}`}
            role="option"
            data-find={option.kind}
            aria-selected={active === i}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(option)}
          >
            {option.kind === "name" ? (
              <>{option.item.label}<small>{option.item.hint}</small></>
            ) : (
              <>{option.kind === "search" ? "Search messages for" : "Ask Booker Bot:"} &quot;{option.query}&quot;</>
            )}
          </div>
        ))}
      </div>}
    </div>
  );
}
