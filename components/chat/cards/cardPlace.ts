import { createContext } from "react";

/** Which spot of a view a card is in, e.g. "dual:0" or "six:3". "page" when it is not on a card. */
export const CardPlace = createContext("page");
