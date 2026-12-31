import { useCallback, useSyncExternalStore } from "react";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const COARSE_POINTER_QUERY = "(pointer: coarse)";
/** Up to this width the workspace has the frame of a phone: the outline, the panel and the tables share one place. Matches phone-frame.css. */
export const ONE_COLUMN_QUERY = "(max-width: 980px)";
/** Up to this width two compared pictures share one place. Matches compare.css. */
export const ONE_PICTURE_QUERY = "(max-width: 640px)";
/** A lying phone, or a window as low: the sheet stands beside the part. Matches phone-frame.css. */
export const LYING_PHONE_QUERY = "(min-width: 561px) and (max-width: 980px) and (max-height: 640px) and (orientation: landscape)";
/** An upright phone where the part would be small over an open sheet. */
export const LOW_PHONE_QUERY = "(max-width: 980px) and (max-height: 700px)";
/** A phone, upright or lying, or a window as low. Matches phone-frame.css, answer.css, compare.css and sheet-tables.css. */
export const PHONE_QUERY = "(max-width: 640px), (max-width: 980px) and (max-height: 640px) and (orientation: landscape)";

function mediaQueryList(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(query);
}

export const matchesMedia = (query: string): boolean => mediaQueryList(query)?.matches === true;

/** A text that says what to click, for the pointer in hand: a finger taps. */
export const inPointerWords = (text: string): string => (matchesMedia(COARSE_POINTER_QUERY) ? text.replace(/\bclick/gu, "tap").replace(/\bClick/gu, "Tap") : text);

/** Live match state of a CSS media query; false where matchMedia is unavailable (SSR, tests). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const list = mediaQueryList(query);
    if (!list) return () => undefined;
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => matchesMedia(query), () => false);
}
