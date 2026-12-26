import { createContext, useContext } from "react";
import type { Job, Report, Session, Settings, ThemeChoice } from "./lib/types";

export interface AppState {
  session: Session;
  settings: Settings;
  jobs: Job[];
  /** The theme on screen now. With the "system" choice it follows the operating system. */
  theme: "light" | "dark";
  /** What the user chose in Settings. */
  themeChoice: ThemeChoice;
  report: Report | null;
  setReport: (r: Report | null) => void;
  /** The job's own screen follows its stream; it hands the live record here so the sidebar and tab title stay current. */
  noteJob?: (j: Job) => void;
  /** A job that ended while its own screen wasn't open, until the user opens or dismisses it. */
  justEnded?: Job | null;
  dismissEnded?: () => void;
  refreshJobs: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshSession: () => Promise<void>;
  setTheme: (t: ThemeChoice) => void;
  logout: () => void;
}

export const AppCtx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(AppCtx);
  if (!v) throw new Error("AppCtx missing");
  return v;
}
