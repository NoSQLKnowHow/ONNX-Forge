import { createContext, useContext } from "react";
import type { Job, Report, Session, Settings } from "./lib/types";

export interface AppState {
  session: Session;
  settings: Settings;
  jobs: Job[];
  theme: "light" | "dark";
  report: Report | null;
  setReport: (r: Report | null) => void;
  refreshJobs: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshSession: () => Promise<void>;
  setTheme: (t: "light" | "dark") => void;
  logout: () => void;
}

export const AppCtx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(AppCtx);
  if (!v) throw new Error("AppCtx missing");
  return v;
}
