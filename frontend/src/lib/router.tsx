import { flushSync } from "react-dom";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Route =
  | { name: "home" }
  | { name: "models"; model: string | null }
  | { name: "configure" }
  | { name: "job"; id: string }
  | { name: "history" }
  | { name: "settings" };

export function parseRoute(pathname: string, search = ""): Route {
  const parts = pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts[0] === "configure") return { name: "configure" };
  if (parts[0] === "jobs" && /^[0-9a-f]{32}$/.test(parts[1] ?? "")) return { name: "job", id: parts[1] };
  if (parts[0] === "history") return { name: "history" };
  if (parts[0] === "settings") return { name: "settings" };
  const model = new URLSearchParams(search).get("model");
  // "/?model=..." was the Models screen before it moved to /models; old links still open it.
  if (parts.length === 0 && !model) return { name: "home" };
  return { name: "models", model: model && model.length <= 200 ? model : null };
}

/**
 * Change the screen as one movement where the browser can: what both screens share (the model id, the step marker)
 * travels to its new place while the rest cross-fades. Otherwise, or with reduced motion, it switches at once.
 * "in" is the way from the forge into the working screens.
 */
let latest: ViewTransition | null = null;
export function glide(show: () => void, kind: "in" | "plain" = "plain"): void {
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (typeof document.startViewTransition !== "function" || reduce) return show();
  const root = document.documentElement;
  // From a scrolled page the marker would fly in from off screen, so then it only fades.
  root.dataset.move = kind === "plain" && window.scrollY > 20 ? "scrolled" : kind;
  const t = document.startViewTransition(show);
  latest = t;
  void t.ready.catch(() => undefined); // a skipped movement still switches the screen
  void t.finished.catch(() => undefined).then(() => { if (latest === t) delete root.dataset.move; }); // a newer move has its own mark
}

/** What a screen kept with this entry of the browser's history, so Back returns to it as it was. A new visit starts fresh. */
export function keptView<T extends object>(): Partial<T> {
  const s: unknown = window.history.state;
  return s && typeof s === "object" && "view" in s && s.view && typeof s.view === "object" ? s.view : {};
}
export function keepView(view: object): void {
  try {
    window.history.replaceState({ view }, "");
  } catch { /* Safari allows only so many a minute: then Back returns to a slightly older view */ }
}

interface RouterCtx {
  route: Route;
  /** `replace` is for redirects: the page left behind is not kept, so Back doesn't return to it. */
  navigate: (path: string, opts?: { replace?: boolean }) => void;
}
const Ctx = createContext<RouterCtx>({ route: { name: "home" }, navigate: () => {} });

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState({ path: window.location.pathname, search: window.location.search });
  useEffect(() => {
    const on = () => setLoc({ path: window.location.pathname, search: window.location.search });
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const navigate = useCallback((path: string, opts?: { replace?: boolean }) => {
    const fromHome = parseRoute(window.location.pathname, window.location.search).name === "home";
    window.history[opts?.replace ? "replaceState" : "pushState"](null, "", path);
    const show = () => {
      flushSync(() => setLoc({ path: window.location.pathname, search: window.location.search }));
      if (window.location.hash) return; // a link to one part of a screen: that screen scrolls and focuses it itself
      window.scrollTo(0, 0);
      // Start the keyboard and the screen reader at the new screen's title, not back at the top of the sidebar.
      document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    };
    glide(show, fromHome ? "in" : "plain");
  }, []);
  const route = useMemo(() => parseRoute(loc.path, loc.search), [loc]);
  return <Ctx.Provider value={{ route, navigate }}>{children}</Ctx.Provider>;
}

export const useRouter = () => useContext(Ctx);
