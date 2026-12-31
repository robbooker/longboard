import { useEffect, useRef } from "react";
import s from "./LiveChart.module.css";

export type Menu = { x: number; y: number; id?: string; choose: () => void; close: () => void };
export const Bell = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11a7 7 0 0 1 14 0v3l2 4H3l2-4zM10 21h4M12 2v2" /></svg>;

export function AlertMenu({ menu }: { menu: Menu }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = ref.current!;
    button.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (!button.contains(event.target as Node)) menu.close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("wheel", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("wheel", outside, true);
    };
  }, [menu]);
  return (
    <div className={s.alertMenu} role="menu" style={{ left: menu.x, top: menu.y }}>
      <button ref={ref} role="menuitem" type="button" onClick={menu.choose} onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") menu.close();
        else if (!event.key.startsWith("Arrow")) return;
        event.preventDefault();
        event.stopPropagation();
      }}><Bell />{menu.id ? "Remove alert" : "Alert"}</button>
    </div>
  );
}
