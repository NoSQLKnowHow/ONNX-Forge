import type { ReactNode } from "react";
import { useApp } from "../app-context";
import { shortAge } from "../lib/format";
import { useRouter } from "../lib/router";
import { Icon, OracleO } from "./ui";

export function Crumbs({ items }: { items: string[] }) {
  return (
    <div className="crumbs">
      {items.map((c, i) => (
        <span key={`${c}-${i}`} className="crumb-item">
          {i > 0 && <span className="sep"> / </span>}
          <span className={i === items.length - 1 ? "here" : undefined}>{c}</span>
        </span>
      ))}
    </div>
  );
}

export function PageHeader({ crumbs, title, sub, actions }: { crumbs: string[]; title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <Crumbs items={crumbs} />
        <h1 className="ph-title">{title}</h1>
        {sub && <div className="ph-sub">{sub}</div>}
      </div>
      {actions && <div className="ph-actions">{actions}</div>}
    </header>
  );
}

function Rail({ active }: { active: "models" | "history" | "settings" }) {
  const { navigate } = useRouter();
  const { session, jobs, theme, setTheme } = useApp();
  const recent = jobs.slice(0, 3);
  const dot = (s: string) => (s === "failed" ? "dot fail" : s === "completed" ? "dot" : "dot warn");
  return (
    <nav className="rail" aria-label="Main">
      <div className="brand">
        <OracleO className="oval-o" />
        <span className="wordmark">ONNX Forge</span>
        <span className="tag">v{session.version}</span>
      </div>
      <div className="nav-label">Workspace</div>
      <button type="button" className="nav-item" onClick={() => navigate("/")}>
        <Icon name="home" /> Home
      </button>
      <button type="button" className={`nav-item${active === "models" ? " active" : ""}`} aria-current={active === "models" ? "page" : undefined} onClick={() => navigate("/models")}>
        <Icon name="grid" /> Models
      </button>
      <button type="button" className={`nav-item${active === "history" ? " active" : ""}`} aria-current={active === "history" ? "page" : undefined} onClick={() => navigate("/history")}>
        <Icon name="history" /> History
      </button>
      <button type="button" className={`nav-item${active === "settings" ? " active" : ""}`} aria-current={active === "settings" ? "page" : undefined} onClick={() => navigate("/settings")}>
        <Icon name="settings" /> Settings
      </button>
      {recent.length > 0 && (
        <>
          <div className="nav-label">Recent jobs</div>
          <div className="rail-jobs">
            {recent.map((j) => (
              <div key={j.id} className="job" role="link" tabIndex={0} onClick={() => navigate(`/jobs/${j.id}`)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && navigate(`/jobs/${j.id}`)}>
                <span className={dot(j.status)} />
                <span className="nm">{j.request.target_name}</span>
                <span className="age">{shortAge(j.created_at)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="rail-foot">
        <button type="button" className="theme-btn" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          <Icon name={theme === "dark" ? "sun" : "moon"} /> {theme === "dark" ? "Light" : "Dark"}
        </button>
        <span className="ver">{session.version}</span>
      </div>
    </nav>
  );
}

export function Footer() {
  const { session } = useApp();
  return (
    <footer className="footer">
      <span>&copy; 2026 Oracle.</span>
      <span className="dot">·</span>
      <span>Independent project, not endorsed by Oracle</span>
      <span className="dot">·</span>
      <span>ONNX Forge v{session.version}</span>
      <span className="dot">·</span>
      <a href={session.source_url} target="_blank" rel="noopener noreferrer">Source</a>
    </footer>
  );
}

export function Shell({ active, children }: { active: "models" | "history" | "settings"; children: ReactNode }) {
  const { session } = useApp();
  return (
    <div className="shell">
      <Rail active={active} />
      <div className="main">
        <div className="strip" />
        {session.mock && (
          <div className="mock-banner" role="status">
            <b>Mock converter.</b> Bundles made in this mode are placeholders, not usable embedding models. Run the OML4Py image for real conversions.
          </div>
        )}
        {children}
        <Footer />
      </div>
    </div>
  );
}
