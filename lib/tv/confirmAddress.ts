import { TV_TOKEN_RE } from "./subscribe";

/** Where this tab keeps the confirm token once it is out of the address, so a reload still works. */
export const TV_CONFIRM_TOKEN_KEY = "tv-confirm-token";

/**
 * The confirm link carries its token in the page address (?t=...), and the site's Google tag
 * reports the page address. This small script sits in the confirm page's own HTML, so the browser
 * runs it while reading the page, before the tag (which loads after the page is interactive) can
 * report anything. It takes ?t out of the address with history.replaceState and keeps the token in
 * this tab's sessionStorage instead. The Confirm form already holds the token in a hidden field.
 *
 * "ready" (a well-formed token came in): keep it for this tab, clean the address.
 * "invalid": a bad ?t is cleaned from the address too and the kept token forgotten. With no ?t at
 * all (a reload of the cleaned address) and a token kept in this tab, go back to the link once so
 * the server draws the Confirm button again; that page cleans its address the same way.
 */
export function tvConfirmAddressScript(state: "ready" | "invalid"): string {
  const key = JSON.stringify(TV_CONFIRM_TOKEN_KEY);
  const clean = `u.searchParams.delete("t");history.replaceState(history.state,"",u.pathname+u.search+u.hash);`;
  const body =
    state === "ready"
      ? `if(t===null)return;try{sessionStorage.setItem(${key},t)}catch(e){}${clean}`
      : `if(t!==null){try{sessionStorage.removeItem(${key})}catch(e){}${clean}return}` +
        `var s=null;try{s=sessionStorage.getItem(${key})}catch(e){}` +
        `if(s&&${TV_TOKEN_RE}.test(s)){document.documentElement.style.visibility="hidden";u.searchParams.set("t",s);location.replace(u.pathname+u.search+u.hash)}`;
  return `(function(){try{var u=new URL(location.href),t=u.searchParams.get("t");${body}}catch(e){}})();`;
}
