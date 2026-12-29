import juniper from "./Juniper.module.css";
import rowan from "../rowan/Rowan.module.css";
import alder from "../alder/Alder.module.css";

export const layoutStyles = (theme?: string) =>
  theme === "rowan" ? rowan : theme === "alder" ? alder : juniper;
