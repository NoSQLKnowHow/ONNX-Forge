import { useEffect, useRef, useState, type FormEvent } from "react";
import { useApp } from "../app-context";
import { Footer } from "../components/Shell";
import { Button, Icon, OracleO } from "../components/ui";
import { useForge } from "../forge/ForgeStage";
import { api } from "../lib/api";
import { formatDuration, isModelId, shortAge } from "../lib/format";
import { isReady } from "../lib/proof";
import { useRouter } from "../lib/router";
import type { FeaturedModel, Job } from "../lib/types";

const WHITE_HOT = "#fff1d6";
const GLOW = "0 0 6px rgba(255, 190, 110, .9), 0 0 26px rgba(255, 122, 30, .85), 0 0 70px rgba(199, 70, 52, .75)";

export function Home() {
  const { session, jobs, justEnded } = useApp();
  const { navigate } = useRouter();
  const forge = useForge();
  const { onStrike } = forge;
  const [featured, setFeatured] = useState<FeaturedModel[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const lines = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    api.featured().then((r) => setFeatured(r.models.slice(0, 3))).catch(() => setFeatured([]));
  }, []);

  // Every blow heats one of the two sentences, which then cools back to steel.
  useEffect(() => {
    let blow = 0;
    return onStrike((power) => {
      const el = lines.current[blow++ % 2];
      if (!el || typeof el.animate !== "function") return;
      const rest = getComputedStyle(el).color;
      el.animate(
        [
          { color: WHITE_HOT, textShadow: GLOW, offset: 0 },
          { color: "#ffb566", textShadow: "0 0 22px rgba(224, 102, 28, .7), 0 0 60px rgba(199, 70, 52, .5)", offset: 0.3 },
          { color: rest, textShadow: "0 0 0 rgba(199, 70, 52, 0)", offset: 1 },
        ],
        { duration: 700 + 700 * power, easing: "ease-out" },
      );
    });
  }, [onStrike]);

  // The hammer lands first, then the check starts: once, and only if the user is still here by then.
  const pending = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const go = (id: string) => {
    if (pending.current) return;
    pending.current = true;
    forge.strike(() => { if (here.current) navigate(`/models?model=${encodeURIComponent(id)}`); });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const id = input.trim();
    if (!isModelId(id)) {
      setError("That does not look like a Hugging Face model id. Use the form organisation/model-name.");
      return;
    }
    go(id);
  };

  return (
    <div className="home">
      <header className="home-bar">
        <div className="home-brand"><OracleO /><span>ONNX Forge</span></div>
        <nav aria-label="Main">
          <button type="button" onClick={() => navigate("/models")}>Models</button>
          <button type="button" onClick={() => navigate("/history")}>History</button>
          <button type="button" onClick={() => navigate("/settings")}>Settings</button>
        </nav>
        <div className="home-tools">
          <button type="button" aria-pressed={forge.sound} disabled={!forge.burning || forge.status !== "live"} onClick={() => forge.setSound(!forge.sound)}>
            <Icon name={forge.sound ? "sound" : "mute"} /> <span>{forge.sound ? "Sound on" : "Sound off"}</span>
          </button>
          <button type="button" onClick={() => forge.setBurning(!forge.burning)}>
            <Icon name={forge.burning ? "pause" : "play"} /> <span>{forge.burning ? "Pause the forge" : "Light the forge"}</span>
          </button>
        </div>
      </header>
      {session.mock && (
        <div className="mock-banner" role="status">
          <b>Mock converter.</b> Bundles made in this mode are placeholders, not usable embedding models. Run the OML4Py image for real conversions.
        </div>
      )}
      <main className="home-main">
        <div className="home-lead">
          <h1 tabIndex={-1}>
            <span ref={(el) => { lines.current[0] = el; }}>Raw model in.</span>{" "}
            <span ref={(el) => { lines.current[1] = el; }}>Oracle-ready ONNX out.</span>
          </h1>
          <p>Name a Hugging Face embedding model. ONNX Forge checks that Oracle can load it, converts it, and hands you a bundle to load into your database.</p>
          <form onSubmit={submit} noValidate>
            <label htmlFor="home-model">Hugging Face model id</label>
            <div className={`home-field${error ? " invalid" : ""}`}>
              <input
                id="home-model"
                value={input}
                placeholder="BAAI/bge-base-en-v1.5"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "home-model-error" : undefined}
                onChange={(e) => { setInput(e.target.value); setError(null); forge.tap(); }}
              />
              <Button type="submit" variant="primary" disabled={!input.trim()}>Check model</Button>
            </div>
            {error && <div className="home-error" id="home-model-error" role="alert">{error}</div>}
          </form>
          {featured.length > 0 && (
            <div className="home-picks">
              <span>Or start with</span>
              {featured.map((f) => (
                <button key={f.id} type="button" title={f.summary} onClick={() => go(f.id)}>{f.id.split("/").pop()}</button>
              ))}
            </div>
          )}
        </div>
        <button type="button" className="home-anvil" aria-label="Strike the anvil" disabled={!forge.burning || forge.status !== "live"} onClick={() => forge.strike()} />
      </main>
      <Bench jobs={jobs} fresh={justEnded ?? null} open={(id) => navigate(`/jobs/${id}`)} />
      <Footer />
    </div>
  );
}

const STATUS: Record<Job["status"], string> = { queued: "Waiting its turn", running: "In the fire", completed: "Forged", failed: "Failed", cancelled: "Cancelled" };

/** The newest conversions, straight from the job list. The running one counts up; one that just ended says what to do next. */
function Bench({ jobs, fresh, open }: { jobs: Job[]; fresh: Job | null; open: (id: string) => void }) {
  const shown = jobs.slice(0, 4);
  const active = shown.some((j) => j.status === "running");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  if (shown.length === 0) {
    return (
      <section className="home-bench bare" aria-label="Recent conversions">
        <p><b>The bench is empty.</b> Your converted models will be laid out here.</p>
      </section>
    );
  }
  return (
    <section className="home-bench" aria-label="Recent conversions">
      {shown.map((j) => {
        const running = j.status === "running";
        const step = running ? j.steps.find((s) => s.status === "running")?.label : undefined;
        const n = Math.min(j.steps.filter((s) => s.status === "done").length + 1, j.steps.length);
        const isFresh = fresh?.id === j.id;
        const age = running ? formatDuration(Math.max(0, (now - Date.parse(j.started_at ?? j.created_at)) / 1000)) : shortAge(j.created_at);
        return (
          <button key={j.id} type="button" className={`piece ${j.status}${isFresh ? " fresh" : ""}`} onClick={() => open(j.id)}>
            <span className="piece-state">{isFresh && j.status === "completed" ? "Just forged" : STATUS[j.status]}{running && ` · step ${n} of ${j.steps.length}`}<i>{age}</i></span>
            <span className="piece-name">{j.request.target_name}</span>
            {isFresh ? (
              <span className="piece-next">{isReady(j) ? "Load it into Oracle" : j.status === "completed" ? "See the result" : "See what happened"} <Icon name="arrow" /></span>
            ) : (
              <span className="piece-from">{step ?? j.request.model_id}</span>
            )}
            {running && <span className="piece-track" aria-hidden="true">{j.steps.map((s) => <span key={s.key} className={s.status} />)}</span>}
          </button>
        );
      })}
      <span className="sr-only" role="status">{fresh && `${fresh.request.target_name} ${isReady(fresh) ? "is ready to load into Oracle" : fresh.status === "completed" ? "was converted" : "could not be converted"}.`}</span>
    </section>
  );
}
