"use client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject, type TextareaHTMLAttributes } from "react";
import { hasTextStyle, toggleTextStyle } from "@/lib/chatTextStyleEdit";
import type { TextStyle } from "@/lib/chatTextStyle";
import styles from "./ChatComposer.module.css";

type Input = RefObject<HTMLTextAreaElement | null>;
const buttons = [
  { style: "bold", label: "Bold", key: "B", icon: <strong>B</strong> },
  { style: "italic", label: "Italic", key: "I", icon: <em>I</em> },
  { style: "strike", label: "Strikethrough", key: "Shift+X", icon: <s>S</s> },
] as const;

export function textStyleExtra(input: Input) {
  return {
    key: "styles",
    label: "Bold, italic, strikethrough",
    onSelect: () => input.current?.dispatchEvent(new Event("chat-open-styles")),
  };
}

export function keepsStyleFocus(box: HTMLTextAreaElement | null, bar: HTMLDivElement | null, target: Node | null) {
  return !!target && (target === box || !!bar?.contains(target));
}

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> & {
  inputRef?: Input;
  mentionNames?: string[];
  value: string;
  onValue: (value: string, cursor: number) => void;
  listOpen?: boolean;
};

function useTextStyle(input: Input, { value, onValue, listOpen, mentionNames }: Props) {
  const [pinned, pin] = useState(false);
  const [selection, select] = useState([0, 0]);
  const dragging = useRef(false);
  const selecting = useRef(false);
  const [start, end] = selection;
  const visible = !listOpen && (pinned || !!value.slice(start, end).trim());

  function close() {
    pin(false);
    select([0, 0]);
  }
  const refresh = useCallback(() => {
    const box = input.current;
    if (!dragging.current && !selecting.current && box && document.activeElement === box)
      select([box.selectionStart, box.selectionEnd]);
  }, [input]);
  useEffect(() => {
    const box = input.current;
    function open() {
      box?.focus();
      pin(true);
      refresh();
    }
    // A drag can end outside the box. Only listen globally during that drag.
    function watchDrag() {
      dragging.current = true;
      window.addEventListener("pointerup", release);
      window.addEventListener("pointercancel", release);
    }
    function release() {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      dragging.current = false;
      refresh();
    }
    const form = box?.form;
    form?.addEventListener("submit", close);
    box?.addEventListener("chat-open-styles", open);
    box?.addEventListener("pointerdown", watchDrag);
    return () => {
      form?.removeEventListener("submit", close);
      box?.removeEventListener("chat-open-styles", open);
      box?.removeEventListener("pointerdown", watchDrag);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [input, refresh]);

  function apply(style: TextStyle) {
    const box = input.current;
    if (!box || box.disabled || box.readOnly) return;
    box.focus();
    const next = toggleTextStyle(value, box.selectionStart, box.selectionEnd, style, mentionNames);
    if (next.value === value) {
      box.setSelectionRange(next.start, next.end);
      refresh();
      return;
    }
    if (box.maxLength >= 0 && next.value.length > box.maxLength) return;
    // Replace only the changed range so the browser can undo this as one edit.
    let a = 0;
    let b = value.length;
    let c = next.value.length;
    while (a < b && value[a] === next.value[a]) a++;
    while (b > a && c > a && value[b - 1] === next.value[c - 1]) {
      b--;
      c--;
    }
    box.setSelectionRange(a, b);
    if (!document.execCommand?.("insertText", false, next.value.slice(a, c))) {
      box.value = next.value;
      onValue(next.value, next.start);
    }
    box.setSelectionRange(next.start, next.end);
    refresh();
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    if (event.key === "Escape" && visible) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return true;
    }
    if ((event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key)) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")) selecting.current = true;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
    const shortcut = (event.shiftKey ? "Shift+" : "") + event.key.toUpperCase();
    const button = buttons.find(b => b.key === shortcut);
    if (!button) return false;
    event.preventDefault();
    if (!event.repeat) apply(button.style);
    return true;
  }
  return { visible, pinned, selecting, refresh, start, end, close, apply, keyDown };
}

export function StyleTextarea(props: Props) {
  const { inputRef, value, onValue, listOpen, mentionNames, ...attrs } = props;
  const local = useRef<HTMLTextAreaElement>(null);
  const input = inputRef ?? local;
  const bar = useRef<HTMLDivElement>(null);
  const tools = useTextStyle(input, { value, onValue, listOpen, mentionNames });
  function leave(target: Node | null) {
    if (!tools.pinned && !keepsStyleFocus(input.current, bar.current, target)) tools.close();
  }
  const modifier = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
  const field = (
    <>
      <textarea
        {...attrs}
        ref={input}
        value={value}
        onChange={e => onValue(e.target.value, e.target.selectionStart)}
        onSelect={e => { attrs.onSelect?.(e); tools.refresh(); }}
        onBlur={e => {
          tools.selecting.current = false;
          attrs.onBlur?.(e);
          leave(e.relatedTarget);
        }}
        onKeyDown={e => { if (!tools.keyDown(e)) attrs.onKeyDown?.(e); }}
        onKeyUp={e => {
          tools.selecting.current = false;
          if (e.key !== "Escape") tools.refresh();
        }}
      />
      {tools.visible && (
        <div ref={bar} onBlur={e => leave(e.relatedTarget)} className={styles.styleTools} role="toolbar" aria-label="Text style"
          onPointerDown={e => e.preventDefault()}
          onKeyDown={e => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              tools.close();
              input.current?.focus();
            }
          }}>
          {buttons.map(({ style, label, key, icon }) => (
            <button key={style} type="button" aria-label={label} title={`${label} (${modifier}${key})`}
              aria-pressed={hasTextStyle(value, tools.start, tools.end, style)}
              onClick={() => tools.apply(style)}>{icon}</button>
          ))}
          {tools.pinned && <button type="button" aria-label="Close text style" onClick={() => { tools.close(); input.current?.focus(); }}>×</button>}
        </div>
      )}
    </>
  );
  return inputRef ? field : <div className={styles.editField}>{field}</div>;
}
