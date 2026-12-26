import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import still from "./still.jpg";
import type { Forge, Mood } from "./scene";
import { ForgeSound } from "./sound";

const PREF_KEY = "onnxforge.forge";

/** "live" is the moving 3D scene; "still" is a picture of it, for browsers or people who don't want it moving. */
export type StageStatus = "still" | "loading" | "live";

interface ForgeApi {
  status: StageStatus;
  /** Whether the forge is meant to be moving. */
  burning: boolean;
  setBurning: (on: boolean) => void;
  sound: boolean;
  setSound: (on: boolean) => void;
  tap: () => void;
  /** Bring the hammer down, then run `then` when it lands (or straight away if there is no moving hammer). */
  strike: (then?: () => void) => void;
  /** Called on every blow. Returns a function that stops the calls. */
  onStrike: (fn: (power: number) => void) => () => void;
}

const Ctx = createContext<ForgeApi | null>(null);
export function useForge(): ForgeApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("ForgeStage missing");
  return v;
}

function readPref(): boolean | null {
  try {
    const v = localStorage.getItem(PREF_KEY);
    return v === "on" ? true : v === "off" ? false : null;
  } catch {
    return null;
  }
}
const prefersStill = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const canDraw = () => typeof WebGL2RenderingContext !== "undefined";

/** The forge behind the sign-in and home pages. It stays mounted across the two, so signing in lights the fire. */
export function ForgeStage({ mood, ready = true, children }: { mood: Mood; /** The page's own content is up. */ ready?: boolean; children: ReactNode }) {
  const [burning, setBurningState] = useState(() => readPref() ?? !prefersStill());
  const [status, setStatus] = useState<StageStatus>("still");
  const [sound, setSoundState] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const forge = useRef<Forge | null>(null);
  const speaker = useRef<ForgeSound | null>(null);
  const listeners = useRef(new Set<(power: number) => void>());
  const latest = useRef({ mood, burning });
  // Once started, the scene is kept and only paused, so turning it back on is instant.
  const [wanted, setWanted] = useState(burning && canDraw());
  // Setting up the scene keeps the browser busy, so what the page is for comes first: fetch the scene at once, start it after.
  const [begun, setBegun] = useState(false);
  useEffect(() => {
    if (wanted && !begun) import("./scene").catch(() => undefined); // the start below deals with a failure
  }, [wanted, begun]);
  useEffect(() => {
    if (!ready || begun) return;
    let timer = 0;
    const raf = requestAnimationFrame(() => { timer = window.setTimeout(() => setBegun(true), 60); }); // once this frame is on screen
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); };
  }, [ready, begun]);

  useEffect(() => {
    latest.current = { mood, burning };
    forge.current?.setMood(mood);
    forge.current?.setRunning(burning);
  }, [mood, burning]);

  useEffect(() => {
    const el = host.current;
    if (!wanted || !begun || !el) return;
    // A fresh canvas each time: a disposed WebGL context can't be used again.
    const canvas = document.createElement("canvas");
    el.appendChild(canvas);
    let gone = false;
    const giveUp = () => {
      if (gone) return;
      setStatus("still");
      setWanted(false);
      setBurningState(false);
    };
    canvas.addEventListener("webglcontextlost", giveUp);
    setStatus("loading");
    import("./scene")
      .then(({ createForge }) => {
        if (gone) return;
        const f = createForge(
          canvas,
          {
            onStrike: (power) => {
              speaker.current?.strike(power);
              listeners.current.forEach((fn) => fn(power));
            },
            onQuench: () => speaker.current?.quench(),
            onFirstFrame: () => { canvas.classList.add("ready"); setStatus("live"); },
            onTooSlow: giveUp,
          },
          latest.current.mood,
          readPref() === true,
        );
        f.setRunning(latest.current.burning);
        forge.current = f;
      })
      .catch(giveUp); // no WebGL, or the scene couldn't be fetched: the picture stays
    return () => {
      gone = true;
      canvas.removeEventListener("webglcontextlost", giveUp);
      forge.current?.dispose();
      forge.current = null;
      canvas.remove();
    };
  }, [wanted, begun]);

  useEffect(() => () => { speaker.current?.dispose(); speaker.current = null; }, []);

  const setBurning = useCallback((on: boolean) => {
    try { localStorage.setItem(PREF_KEY, on ? "on" : "off"); } catch { /* the choice just isn't remembered */ }
    setBurningState(on);
    if (on && canDraw()) setWanted(true);
    if (!on) { speaker.current?.off(); setSoundState(false); }
  }, []);
  const setSound = useCallback((on: boolean) => {
    speaker.current ??= new ForgeSound();
    if (!on) speaker.current.off();
    setSoundState(on && speaker.current.on());
  }, []);
  const tap = useCallback(() => forge.current?.tap(), []);
  const onStrike = useCallback((fn: (power: number) => void) => {
    listeners.current.add(fn);
    return () => { listeners.current.delete(fn); };
  }, []);
  const strike = useCallback((then?: () => void) => {
    const live = forge.current && latest.current.burning && !document.hidden;
    if (!live) { then?.(); return; }
    if (then) {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        listeners.current.delete(landed);
        then();
      };
      const landed = () => { setTimeout(finish, 140); }; // long enough to see it land
      const timer = setTimeout(finish, 520);
      listeners.current.add(landed);
    }
    forge.current?.strike();
  }, []);

  const api = useMemo<ForgeApi>(
    () => ({ status, burning, setBurning, sound, setSound, tap, strike, onStrike }),
    [status, burning, setBurning, sound, setSound, tap, strike, onStrike],
  );
  return (
    <Ctx.Provider value={api}>
      <div className={`forge forge-${mood}`} data-theme="dark">
        <div className="forge-stage" ref={host} aria-hidden="true">
          <img src={still} alt="" />
        </div>
        <div className="forge-shade" aria-hidden="true" />
        {children}
      </div>
    </Ctx.Provider>
  );
}
