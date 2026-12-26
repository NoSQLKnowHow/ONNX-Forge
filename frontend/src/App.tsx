import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppCtx, useApp, type AppState } from "./app-context";
import { ConnectionNotice, ScreenGuard } from "./components/Safety";
import { ShellWaiting } from "./components/Shell";
import { ForgeStage } from "./forge/ForgeStage";
import { api, ApiError, configureApi } from "./lib/api";
import { announce } from "./lib/notify";
import { toToken } from "./lib/paste";
import { isReady } from "./lib/proof";
import { RouterProvider, useRouter } from "./lib/router";
import { clearToken, loadToken, saveToken } from "./lib/token";
import type { Job, Report, Session, Settings, ThemeChoice } from "./lib/types";
import { Configure } from "./screens/Configure";
import { History } from "./screens/History";
import { Home } from "./screens/Home";
import { JobScreen } from "./screens/Job";
import { Login, type LoginError } from "./screens/Login";
import { Models } from "./screens/Models";
import { SettingsScreen } from "./screens/Settings";

const THEME_KEY = "onnxforge.theme";
const REPORT_KEY = "onnxforge.report";

const TOKEN_REFUSED: LoginError = { title: "That token was not accepted", message: "Copy the whole token or link and try again. The command below prints the current one." };

/** A failed sign-in that wasn't a refused token: the server couldn't be reached, or answered with an error. */
function signInFailure(e: unknown): LoginError {
  if (e instanceof ApiError && e.status === 0) return { title: "Could not connect", message: e.message };
  return { title: "Could not sign in", message: e instanceof ApiError ? e.message : "Could not reach ONNX Forge." };
}

function initialThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

const DARK_QUERY = "(prefers-color-scheme: dark)";
/** The browser's light or dark preference, which follows the operating system. Light where it can't be read. */
function systemPrefersDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

function initialReport(): Report | null {
  try {
    const raw = sessionStorage.getItem(REPORT_KEY);
    return raw ? (JSON.parse(raw) as Report) : null;
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <RouterProvider>
      <ScreenGuard><Root /></ScreenGuard>
    </RouterProvider>
  );
}

function Root() {
  const [token, setToken] = useState<string | null>(() => loadToken());
  const [signingIn, setSigningIn] = useState(token === null); // through the form, so the forge is already on screen
  const [loginError, setLoginError] = useState<LoginError | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(initialThemeChoice);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const theme = themeChoice === "system" ? (systemDark ? "dark" : "light") : themeChoice;
  const [report, setReportState] = useState<Report | null>(initialReport);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  // Follow the operating system when it switches between light and dark while the app is open.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(DARK_QUERY);
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const logout = useCallback(() => {
    clearToken();
    setToken(null);
    setSession(null);
  }, []);

  // Sign in whenever we hold a token.
  useEffect(() => {
    if (!token) return;
    configureApi(token, () => {
      setLoginError(TOKEN_REFUSED);
      setToken(null);
      setSession(null);
    });
    let cancelled = false;
    (async () => {
      try {
        const [s, st, j] = await Promise.all([api.session(), api.settings(), api.jobs()]);
        if (cancelled) return;
        saveToken(token);
        setSession(s);
        setSettings(st);
        setJobs(j.jobs);
        setThemeChoice(st.theme);
        try { localStorage.setItem(THEME_KEY, st.theme); } catch { /* ignore */ }
        setLoginError(null);
      } catch (e) {
        if (cancelled) return;
        if (!(e instanceof ApiError) || e.status !== 401) {
          setLoginError(signInFailure(e));
          setToken(null);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const refreshJobs = useCallback(async () => {
    try { setJobs((await api.jobs()).jobs); } catch { /* the 401 handler deals with auth */ }
  }, []);
  const refreshSettings = useCallback(async () => {
    try { setSettings(await api.settings()); } catch { /* ignore */ }
  }, []);
  const refreshSession = useCallback(async () => {
    try { setSession(await api.session()); } catch { /* ignore */ }
  }, []);

  // Keep the sidebar, History and Settings current while a job runs. A job's own screen follows its event stream
  // and refreshes this list when the job ends, so there is nothing to poll while you watch it. Only the running job is
  // asked about: the whole list grows with every conversion, and may be coming over a slow link.
  const { route, navigate } = useRouter();
  const watched = jobs.find((j) => (j.status === "queued" || j.status === "running") && !(route.name === "job" && route.id === j.id))?.id;
  useEffect(() => {
    if (!watched || !session) return;
    const look = async () => {
      try {
        const now = await api.job(watched);
        if (now.status === "queued" || now.status === "running") setJobs((all) => all.map((j) => (j.id === now.id ? now : j)));
        else await refreshJobs(); // it ended, which may also have removed an older bundle
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) await refreshJobs(); // deleted meanwhile
      }
    };
    const t = setInterval(() => void look(), 3000);
    return () => clearInterval(t);
  }, [watched, session, refreshJobs]);

  // Notice a job that ended while its own screen wasn't open.
  const [justEnded, setJustEnded] = useState<Job | null>(null);
  const activeIds = useRef(new Set<string>());
  useEffect(() => {
    for (const j of jobs) {
      if (j.status === "queued" || j.status === "running") activeIds.current.add(j.id);
      else if (activeIds.current.delete(j.id) && !(route.name === "job" && route.id === j.id) && j.status !== "cancelled") setJustEnded(j);
    }
  }, [jobs, route]);
  useAnnouncements(jobs, navigate);
  const openJob = route.name === "job" ? route.id : null;
  const shownEnded = justEnded && justEnded.id !== openJob ? justEnded : null; // noteJob drops it once its screen has opened
  const dismissEnded = useCallback(() => setJustEnded(null), []);
  const noteJob = useCallback((j: Job) => {
    setJobs((all) => (all.some((x) => x.id === j.id) ? all.map((x) => (x.id === j.id ? j : x)) : [j, ...all]));
    setJustEnded((e) => (e?.id === j.id ? null : e));
  }, []);

  /** The server is answering again: catch up on what happened meanwhile. */
  const catchUp = useCallback(() => { void refreshJobs(); void refreshSettings(); void refreshSession(); }, [refreshJobs, refreshSettings, refreshSession]);

  const setTheme = useCallback((t: ThemeChoice) => {
    setThemeChoice(t);
    try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
    void api.patchSettings({ theme: t }).catch(() => undefined);
  }, []);

  const setReport = useCallback((r: Report | null) => {
    setReportState(r);
    try {
      if (r) sessionStorage.setItem(REPORT_KEY, JSON.stringify(r));
      else sessionStorage.removeItem(REPORT_KEY);
    } catch { /* ignore */ }
  }, []);

  const state: AppState | null = useMemo(
    () => (session && settings ? { session, settings, jobs, theme, themeChoice, report, setReport, refreshJobs, refreshSettings, refreshSession, setTheme, logout, noteJob, justEnded: shownEnded, dismissEnded } : null),
    [session, settings, jobs, theme, themeChoice, report, setReport, refreshJobs, refreshSettings, refreshSession, setTheme, logout, noteJob, shownEnded, dismissEnded],
  );

  // Reloading a working screen: wait in the app's own frame. The forge is for sign-in and home.
  if (token && !state && route.name !== "home" && !signingIn) {
    return <ShellWaiting active={route.name === "history" || route.name === "settings" ? route.name : "models"} />;
  }

  // Sign-in and home share one forge: cold while signing in, lit once you are in.
  if (!token || !state || route.name === "home") {
    return (
      <ForgeStage mood={token && state ? "lit" : "banked"} ready={!token || state !== null}>
        {!token ? (
          <Login error={loginError} onSubmit={(t) => { setLoginError(null); setSigningIn(true); setToken(toToken(t)); }} />
        ) : !state ? (
          <div className="login-wrap" role="status" aria-live="polite"><div className="muted">Lighting the forge…</div></div>
        ) : (
          <AppCtx.Provider value={state}>
            <ScreenGuard key={route.name === "job" ? route.id : route.name}><Routes /></ScreenGuard>
            <ConnectionNotice onBack={catchUp} />
          </AppCtx.Provider>
        )}
      </ForgeStage>
    );
  }
  return (
    <AppCtx.Provider value={state}>
      <ScreenGuard key={route.name === "job" ? route.id : route.name}><Routes /></ScreenGuard>
      <ConnectionNotice onBack={catchUp} />
    </AppCtx.Provider>
  );
}

/** The desktop notice, for whoever asked for one: any conversion that ends, whichever screen is open. */
function useAnnouncements(jobs: Job[], navigate: (path: string) => void): void {
  const active = useRef(new Set<string>());
  useEffect(() => {
    for (const j of jobs) {
      if (j.status === "queued" || j.status === "running") active.current.add(j.id);
      else if (active.current.delete(j.id) && j.status !== "cancelled") announce(j, () => navigate(`/jobs/${j.id}`));
    }
  }, [jobs, navigate]);
}

function Routes() {
  const { route } = useRouter();
  const { jobs, justEnded } = useApp();
  const running = jobs.find((j) => j.status === "queued" || j.status === "running");
  const step = running && Math.min(running.steps.filter((s) => s.status === "done").length + 1, running.steps.length);
  const lead = running ? `${step}/${running.steps.length} ${running.request.target_name}` : justEnded ? `${isReady(justEnded) ? "Ready" : justEnded.status === "completed" ? "Converted" : "Failed"}: ${justEnded.request.target_name}` : null;
  useEffect(() => {
    const names = { home: "Home", models: "Models", configure: "Configure", job: "Conversion", history: "History", settings: "Settings" } as const;
    document.title = lead ? `${lead} · ONNX Forge` : `${names[route.name]} · ONNX Forge`;
  }, [route, lead]);
  switch (route.name) {
    case "home": return <Home />;
    case "configure": return <Configure />;
    case "job": return <JobScreen key={route.id} id={route.id} />;
    case "history": return <History />;
    case "settings": return <SettingsScreen />;
    default: return <Models initialModel={route.model} />;
  }
}
