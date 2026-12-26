import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { api, isOnline, onConnection } from "../lib/api";
import { Button, Icon } from "./ui";

/** Says so when the server stops answering, keeps trying, and clears itself when it is back. */
export function ConnectionNotice({ onBack }: { onBack: () => void }) {
  const [online, setOnline] = useState(isOnline);
  const [backAgain, setBackAgain] = useState(false);
  useEffect(() => onConnection(setOnline), []);
  useEffect(() => {
    if (online) return;
    const t = setInterval(() => void api.session().then(() => { setBackAgain(true); onBack(); }, () => undefined), 3000);
    return () => clearInterval(t);
  }, [online, onBack]);
  useEffect(() => {
    if (!backAgain) return;
    const t = setTimeout(() => setBackAgain(false), 4000);
    return () => clearTimeout(t);
  }, [backAgain]);
  return (
    <div className="link-state" role="status">
      {!online ? (
        <div className="ls-card lost"><span className="ls-spin" aria-hidden="true" /><span><b>ONNX Forge isn't answering.</b> Trying again every few seconds. Check that its container is running.</span></div>
      ) : backAgain && (
        <div className="ls-card back"><Icon name="check" /><span><b>Connected again.</b></span></div>
      )}
    </div>
  );
}

/** A fault in one screen must not leave a blank page. */
export class ScreenGuard extends Component<{ children: ReactNode }, { fault: Error | null }> {
  state = { fault: null as Error | null };
  static getDerivedStateFromError(fault: Error) {
    return { fault };
  }
  componentDidCatch(fault: Error, info: ErrorInfo) {
    console.error(fault, info.componentStack);
  }
  render() {
    const { fault } = this.state;
    if (!fault) return this.props.children;
    return (
      <div className="login-wrap">
        <div className="fault" role="alert">
          <h1 tabIndex={-1}>This screen ran into a problem</h1>
          <p>Your conversions are safe: they run on the server, not in this page. Reload to carry on.</p>
          <div className="fault-actions">
            <Button variant="primary" onClick={() => window.location.reload()}>Reload</Button>
            <Button variant="secondary" onClick={() => window.location.assign("/history")}>Open History</Button>
          </div>
          <details><summary>Details for a bug report</summary><code>{fault.name}: {fault.message}</code></details>
        </div>
      </div>
    );
  }
}
