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

interface RouterCtx {
  route: Route;
  navigate: (path: string) => void;
}
const Ctx = createContext<RouterCtx>({ route: { name: "home" }, navigate: () => {} });

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState({ path: window.location.pathname, search: window.location.search });
  useEffect(() => {
    const on = () => setLoc({ path: window.location.pathname, search: window.location.search });
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const navigate = useCallback((path: string) => {
    window.history.pushState(null, "", path);
    setLoc({ path: window.location.pathname, search: window.location.search });
    window.scrollTo(0, 0);
  }, []);
  const route = useMemo(() => parseRoute(loc.path, loc.search), [loc]);
  return <Ctx.Provider value={{ route, navigate }}>{children}</Ctx.Provider>;
}

export const useRouter = () => useContext(Ctx);
