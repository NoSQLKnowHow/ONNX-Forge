import { useCallback, useEffect, useMemo, useState } from "react";
import { AppCtx, type AppState } from "./app-context";
import { ForgeStage } from "./forge/ForgeStage";
import { api, ApiError, configureApi } from "./lib/api";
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

const TOKEN_REFUSED: LoginError = { title: "That token was not accepted", message: "The access token was not accepted." };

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
      <Root />
    </RouterProvider>
  );
}

function Root() {
  const [token, setToken] = useState<string | null>(() => loadToken());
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
  // and refreshes this list when the job ends, so there is nothing to poll while you watch it.
  const { route } = useRouter();
  const pollJobs = jobs.some((j) => (j.status === "queued" || j.status === "running") && !(route.name === "job" && route.id === j.id));
  useEffect(() => {
    if (!pollJobs || !session) return;
    const t = setInterval(() => void refreshJobs(), 3000);
    return () => clearInterval(t);
  }, [pollJobs, session, refreshJobs]);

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
    () => (session && settings ? { session, settings, jobs, theme, themeChoice, report, setReport, refreshJobs, refreshSettings, refreshSession, setTheme, logout } : null),
    [session, settings, jobs, theme, themeChoice, report, setReport, refreshJobs, refreshSettings, refreshSession, setTheme, logout],
  );

  // Sign-in and home share one forge: cold while signing in, lit once you are in.
  if (!token || !state || route.name === "home") {
    return (
      <ForgeStage mood={token && state ? "lit" : "banked"}>
        {!token ? (
          <Login error={loginError} onSubmit={(t) => { setLoginError(null); setToken(t); }} />
        ) : !state ? (
          <div className="login-wrap" role="status" aria-live="polite"><div className="muted">Lighting the forge…</div></div>
        ) : (
          <AppCtx.Provider value={state}>
            <Routes />
          </AppCtx.Provider>
        )}
      </ForgeStage>
    );
  }
  return (
    <AppCtx.Provider value={state}>
      <Routes />
    </AppCtx.Provider>
  );
}

function Routes() {
  const { route } = useRouter();
  useEffect(() => {
    const names = { home: "Home", models: "Models", configure: "Configure", job: "Conversion", history: "History", settings: "Settings" } as const;
    document.title = `${names[route.name]}. ONNX Forge`;
  }, [route]);
  switch (route.name) {
    case "home": return <Home />;
    case "configure": return <Configure />;
    case "job": return <JobScreen key={route.id} id={route.id} />;
    case "history": return <History />;
    case "settings": return <SettingsScreen />;
    default: return <Models initialModel={route.model} />;
  }
}
