import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 720px)";
const media = () => (typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null);
const subscribe = (fn: () => void) => {
  const mq = media();
  mq?.addEventListener?.("change", fn);
  return () => mq?.removeEventListener?.("change", fn);
};

/** Whether the window is phone-sized, kept up to date. For things that move on a phone; mere restyling belongs in the CSS. */
export const useNarrow = (): boolean => useSyncExternalStore(subscribe, () => media()?.matches ?? false);
