import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import styles from "./Juniper.module.css";
export const topHost = styles.host;
export const Bar = dynamic(() => import("./Bar"));
export const Brand = dynamic(() => import("./Bar").then((m) => ({ default: m.Brand })));
export const Face = dynamic(() => import("./Bar").then((m) => ({ default: m.Face })));
export const Members = dynamic(() => import("./Bar").then((m) => ({ default: m.Members })));
export const Card = dynamic(() => import("./Bar").then((m) => ({ default: m.Card })));
export const Navigation = dynamic(() => import("./Navigation"));
const desktop = () => matchMedia("(min-width:1100px)");
function subscribe(change: () => void) {
  const media = desktop();
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}
const inactive = () => () => {};
const server = () => false;
export function useDesktop(theme: string) {
  return useSyncExternalStore(
    theme === "juniper" ? subscribe : inactive,
    () => theme === "juniper" && desktop().matches,
    server,
  );
}
