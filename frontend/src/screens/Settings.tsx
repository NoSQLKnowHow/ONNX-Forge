import { useEffect, useRef, useState } from "react";
import { useApp } from "../app-context";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, DocLink, Help, OracleO, Segmented, Toggle } from "../components/ui";
import { api, ApiError } from "../lib/api";
import * as docs from "../lib/docs";
import { countWord, formatBytes } from "../lib/format";
import type { CacheUsage } from "../lib/types";

const SECTIONS = [
  ["general", "General"],
  ["storage", "Storage"],
  ["network", "Network"],
  ["huggingface", "Hugging Face"],
  ["database", "Database import"],
  ["about", "About"],
] as const;

/** After a nav click, hold its section until the scroll it started settles (no scroll for 150 ms). */
function holdUntilSettled(timer: { current: number | undefined }) {
  window.clearTimeout(timer.current);
  timer.current = window.setTimeout(() => (timer.current = undefined), 150);
}

export function SettingsScreen() {
  const { settings, refreshSettings, refreshSession, setTheme, theme, session, jobs } = useApp();
  const [active, setActive] = useState<string>("general");
  const [msg, setMsg] = useState<{ kind: "info" | "danger"; title: string; text: string } | null>(null);
  const [proxy, setProxy] = useState(settings.proxy_url);
  const [token, setToken] = useState("");
  const [db, setDb] = useState({ dsn: settings.db_import.dsn, user: settings.db_import.user, wallet_dir: settings.db_import.wallet_dir });
  const refs = useRef<Record<string, HTMLElement | null>>({});
  const clickHold = useRef<number | undefined>(undefined);
  const [usage, setUsage] = useState<CacheUsage | null>(null);
  const [limit, setLimit] = useState(String(settings.cache_limit_gb));
  const [confirmClear, setConfirmClear] = useState(false);
  const running = jobs.some((j) => j.status === "queued" || j.status === "running");
  const limitValue = /^\d{1,6}$/.test(limit.trim()) ? Number(limit.trim()) : NaN;
  const limitOk = Number.isInteger(limitValue) && limitValue >= 0 && limitValue <= 100000;

  const loadUsage = () => api.cache().then(setUsage, () => setUsage(null));
  useEffect(() => { void loadUsage(); }, []);

  // Highlight the topmost section in the band near the top of the window. A callback only reports the
  // sections whose visibility changed, so remember which ones are in view rather than judging from one batch.
  // The last sections can never scroll up into the band, so at the bottom of the page the last one counts,
  // and a section picked in the nav stays picked while the scroll it started runs out.
  useEffect(() => {
    const inView = new Set<string>();
    const hold = clickHold; // the ref itself, so cleanup clears whichever timer is pending then
    const pick = () => {
      if (hold.current !== undefined) return;
      const page = document.documentElement;
      const atBottom = window.scrollY > 0 && window.innerHeight + window.scrollY >= page.scrollHeight - 2;
      const id = atBottom ? SECTIONS[SECTIONS.length - 1][0] : SECTIONS.find(([s]) => inView.has(s))?.[0];
      if (id) setActive(id);
    };
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = e.target.id.replace("sec-", "");
          if (e.isIntersecting) inView.add(id);
          else inView.delete(id);
        }
        pick();
      },
      { rootMargin: "-10% 0px -70% 0px" },
    );
    Object.values(refs.current).forEach((el) => el && obs.observe(el));
    const onScroll = () => (hold.current !== undefined ? holdUntilSettled(hold) : pick());
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      obs.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(hold.current);
    };
  }, []);

  const save = async (patch: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try {
      await api.patchSettings(patch);
      await refreshSettings();
      await refreshSession();
      setMsg({ kind: "info", title: "Saved", text: ok });
    } catch (e) {
      setMsg({ kind: "danger", title: "Could not save", text: e instanceof ApiError ? e.message : "Could not save." });
    }
  };

  const clearCache = async () => {
    setConfirmClear(false);
    setMsg(null);
    try {
      const r = await api.clearCache();
      setUsage(r);
      setMsg({ kind: "info", title: "Download cache cleared", text: `Freed ${formatBytes(r.freed_bytes ?? 0)}. The next conversion of each model downloads it again.` });
    } catch (e) {
      setMsg({ kind: "danger", title: "Could not clear the download cache", text: e instanceof ApiError ? e.message : "Could not clear the download cache." });
    }
  };

  const go = (id: string) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    holdUntilSettled(clickHold);
    refs.current[id]?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setActive(id);
  };
  const reg = (id: string) => (el: HTMLElement | null) => { refs.current[id] = el; };

  const testHf = async () => {
    setMsg(null);
    try {
      const r = await api.testHf(token.trim() || undefined);
      setMsg({ kind: "info", title: "Hugging Face check passed", text: r.message });
    } catch (e) {
      setMsg({ kind: "danger", title: "Hugging Face check failed", text: e instanceof ApiError ? e.message : "Hugging Face could not be reached." });
    }
  };

  return (
    <Shell active="settings">
      <PageHeader crumbs={["Settings", SECTIONS.find(([id]) => id === active)?.[1] ?? "General"]} title="Settings" sub="Appearance, network, access to Hugging Face and the optional database import. Nothing here is sent anywhere except Hugging Face and your own database." />
      <div className="workspace medium">
        {msg && <Callout kind={msg.kind} title={msg.title}>{msg.text}</Callout>}
        <div className="settings-grid">
          <nav className="section-nav" aria-label="Settings sections">
            {SECTIONS.map(([id, label]) => (
              <button key={id} type="button" className={active === id ? "active" : ""} aria-current={active === id ? "true" : undefined} onClick={() => go(id)}>
                <span className="nd" />{label}
              </button>
            ))}
          </nav>
          <div className="content">
            <div className="section" id="sec-general" ref={reg("general")}>
              <div className="section-h">General</div>
              <div className="field">
                <div className="field-label">
                  <Help label="Theme"><p>Switches design tokens between light and dark. Light is the default. Applies instantly and is remembered on the server.</p></Help>
                </div>
                <div style={{ maxWidth: 300 }}>
                  <Segmented
                    label="Theme"
                    value={theme}
                    onChange={(t) => setTheme(t)}
                    options={[{ value: "light", label: "Light", sub: "default" }, { value: "dark", label: "Dark", sub: "supported" }]}
                  />
                </div>
              </div>
              <div className="field-help" style={{ marginTop: 16 }}>The {countWord(session.retention_count)} newest bundles are kept on disk. This is fixed in this version.</div>
            </div>

            <div className="section" id="sec-storage" ref={reg("storage")}>
              <div className="section-h">Storage</div>
              <div className="field">
                <div className="field-label">
                  <Help label="Download cache limit">
                    <p>Models downloaded from Hugging Face are kept, so converting the same model again (for example FP32 and then Int8) skips the download.</p>
                    <p>When the cache grows past this limit, the least recently used models are removed after each conversion and when ONNX Forge starts. The model you converted last is always kept. Enter 0 for no limit.</p>
                  </Help>
                </div>
                <div className="field-input with-action">
                  <input type="number" inputMode="numeric" min={0} max={100000} step={1} aria-label="Download cache limit in GB" value={limit} onChange={(e) => setLimit(e.target.value)} />
                  <Button small variant="secondary" disabled={!limitOk || limitValue === settings.cache_limit_gb} onClick={() => save({ cache_limit_gb: limitValue }, limitValue === 0 ? "The download cache has no limit now." : `Download cache limit set to ${limitValue} GB.`).then(loadUsage)}>Save</Button>
                </div>
                <div className="field-help">{limitOk ? "In GB. 0 means no limit." : "Enter a whole number of GB from 0 to 100000."}</div>
              </div>
              <div className="field">
                <div className="field-label">Download cache</div>
                <div className="field-help" aria-live="polite">
                  {usage === null
                    ? "Checking the download cache…"
                    : `${formatBytes(usage.bytes)} used by ${usage.models} ${usage.models === 1 ? "model" : "models"}${usage.limit_bytes > 0 ? ` (limit ${formatBytes(usage.limit_bytes)})` : " (no limit)"}.`}
                </div>
                <div style={{ marginTop: 8 }}>
                  {confirmClear ? (
                    <span className="confirm" style={{ marginLeft: 0 }}>Delete every downloaded model? The next conversion downloads its model again.
                      <Button variant="danger" small onClick={() => void clearCache()}>Yes, clear</Button>
                      <Button variant="ghost" small onClick={() => setConfirmClear(false)}>Keep</Button>
                    </span>
                  ) : (
                    <Button variant="danger" small disabled={running || usage?.bytes === 0} onClick={() => setConfirmClear(true)}>Clear download cache</Button>
                  )}
                </div>
                {running && <div className="field-help">Not available while a conversion is running.</div>}
              </div>
            </div>

            <div className="section" id="sec-network" ref={reg("network")}>
              <div className="section-h">Network</div>
              <div className="field">
                <div className="field-label">
                  <Help label="HTTP(S) proxy">
                    <p>Route Hugging Face traffic through a proxy, for example <code>http://proxy.example.com:3128</code>. Leave empty to connect directly. The standard <code>HTTP_PROXY</code> and <code>HTTPS_PROXY</code> environment variables are also honoured.</p>
                  </Help>
                  <span className="opt">optional</span>
                </div>
                <div className="field-input with-action">
                  <input aria-label="HTTP(S) proxy" placeholder="http://proxy.example.com:3128" value={proxy} onChange={(e) => setProxy(e.target.value)} spellCheck={false} />
                  <Button small variant="secondary" onClick={() => save({ proxy_url: proxy }, "Proxy saved.")}>Save</Button>
                </div>
                <div className="field-help">Only http:// and https:// addresses are accepted.</div>
              </div>
            </div>

            <div className="section" id="sec-huggingface" ref={reg("huggingface")}>
              <div className="section-h">Hugging Face</div>
              <div className="field">
                <div className="field-label">
                  <Help label="Access token">
                    <p>A Hugging Face user access token, needed only for gated or private models. Public models work without one. It is stored on the server's data volume, never shown again, and is not passed to model code you allowed to run.</p>
                    <span className="tip-div" /><span className="tip-doc">Hugging Face docs</span>
                    <p><a href={docs.HF_DOCS_TOKENS} target="_blank" rel="noopener noreferrer">User Access Tokens</a></p>
                  </Help>
                  <span className="opt">optional</span>
                </div>
                <div className="field-input with-action">
                  <input type="password" aria-label="Access token" autoComplete="new-password" placeholder={settings.hf_token_set ? `A token is saved (${settings.hf_token_hint})` : "hf_..."} value={token} onChange={(e) => setToken(e.target.value)} />
                  <Button small variant="secondary" onClick={testHf}>Test</Button>
                  <Button small variant="primary" disabled={!token} onClick={() => save({ hf_token: token }, "Token saved.").then(() => setToken(""))}>Save</Button>
                </div>
                <div className="field-help">
                  {settings.hf_token_set ? <>A token is stored. <button type="button" className="chip" onClick={() => save({ hf_token: "" }, "Token removed.")}>Remove it</button></> : "No token stored."}
                </div>
              </div>
            </div>

            <div className="section" id="sec-database" ref={reg("database")}>
              <div className="section-h">Database import</div>
              <div className="field">
                <div className="toggle-field">
                  <div>
                    <div className="tf-t">
                      <Help label="Allow importing into Oracle Autonomous AI Database">
                        <p>Adds an <b>Import into database</b> action to finished conversions. It stages the model under a temporary name, checks it, then renames it into place and keeps a backup of any previous model.</p>
                        <p>Off by default. The database password is typed for each import and is never stored.</p>
                        <DocLink href={docs.DOCS_ONNX_PIPELINE_26}>ONNX Pipeline Models</DocLink>
                      </Help>
                    </div>
                    <div className="tf-d">Off by default. Needs a wallet mounted into the container and a database user with CREATE MINING MODEL.</div>
                  </div>
                  <Toggle on={settings.db_import.enabled} onChange={(v) => save({ db_import: { enabled: v } }, v ? "Database import is on." : "Database import is off.")} label="Allow database import" />
                </div>
              </div>
              {settings.db_import.enabled && (
                <div style={{ marginTop: 16 }}>
                  <div className="field-row">
                    <div className="field">
                      <div className="field-label">Service alias</div>
                      <div className="field-input"><input aria-label="Service alias" placeholder="mydb_low" value={db.dsn} onChange={(e) => setDb({ ...db, dsn: e.target.value })} spellCheck={false} /></div>
                      <div className="field-help">A name from the wallet's tnsnames.ora.</div>
                    </div>
                    <div className="field">
                      <div className="field-label">Database user</div>
                      <div className="field-input"><input aria-label="Database user" placeholder="EMBEDDING_DEMO" value={db.user} onChange={(e) => setDb({ ...db, user: e.target.value })} spellCheck={false} /></div>
                    </div>
                  </div>
                  <div className="field">
                    <div className="field-label">Wallet directory <span className="opt">inside the container</span></div>
                    <div className="field-input with-action">
                      <input aria-label="Wallet directory" placeholder="/wallet" value={db.wallet_dir} onChange={(e) => setDb({ ...db, wallet_dir: e.target.value })} spellCheck={false} />
                      <Button small variant="primary" onClick={() => save({ db_import: db }, "Database connection saved.")}>Save</Button>
                    </div>
                    <div className="field-help">An absolute path. Mount the wallet read-only, for example <span className="inline-code">-v ~/wallet:/wallet:ro</span>.</div>
                  </div>
                </div>
              )}
            </div>

            <div className="section" id="sec-about" ref={reg("about")}>
              <div className="section-h">About</div>
              <div className="context-band" style={{ marginBottom: 14 }}>
                <OracleO className="about-o" />
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700, color: "var(--ink)" }}>ONNX Forge</div>
                  <div className="mono muted" style={{ fontSize: 11.5, marginTop: 2 }}>v{session.version} · converter: {session.converter}</div>
                  <div style={{ fontSize: 12, marginTop: 8 }}>
                    &copy; 2026 Oracle. Independent project, not endorsed by Oracle.
                  </div>
                </div>
              </div>
              <div className="link-list">
                <a href={docs.DOCS_VECSE_26} target="_blank" rel="noopener noreferrer"><span>AI Vector Search User's Guide (26ai)</span><span className="arr">↗</span></a>
                <a href={docs.DOCS_ONNX_PIPELINE_26} target="_blank" rel="noopener noreferrer"><span>ONNX Pipeline Models for text embedding</span><span className="arr">↗</span></a>
                <a href={docs.DOCS_AI_VECTOR_SEARCH} target="_blank" rel="noopener noreferrer"><span>Oracle AI Vector Search overview</span><span className="arr">↗</span></a>
                <a href={session.source_url} target="_blank" rel="noopener noreferrer"><span>Source repository</span><span className="arr">↗</span></a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
