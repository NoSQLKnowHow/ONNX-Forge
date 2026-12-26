import { useState, type FormEvent } from "react";
import { Button, Callout, OracleO } from "../components/ui";
import { useCopy } from "../lib/copy";

/** Why the last sign-in failed. The title says whose problem it is: the token, or reaching the server. */
export interface LoginError {
  title: string;
  message: string;
}

const LINK_COMMAND = "podman compose exec onnx-forge python -m onnx_forge link";

export function Login({ error, onSubmit }: { error: LoginError | null; onSubmit: (token: string) => void }) {
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const { copied, copy } = useCopy();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };
  return (
    <main className="login-wrap">
      <form className="login" onSubmit={submit}>
        <div className="strip" />
        <div className="login-body">
          <h1 className="login-brand"><OracleO /><span>ONNX Forge</span></h1>
          {error && <Callout kind="danger" title={error.title}>{error.message}</Callout>}
          <div className="field">
            <label className="field-label" htmlFor="access-token">Access token</label>
            <div className="field-input">
              <input id="access-token" type={shown ? "text" : "password"} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus placeholder="Token or sign-in link" value={value} onChange={(e) => setValue(e.target.value)} />
              <button type="button" className="reveal" aria-pressed={shown} aria-label="Show the token" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
            </div>
          </div>
          <Button type="submit" variant="primary" disabled={!value.trim()}>Sign in</Button>
          <div className="login-help">
            <div className="lh-t">Where do I find it?</div>
            <p>Run this in the <b>ONNX-Forge</b> folder on the machine where it runs. It prints your sign-in link, which stays the same across restarts.</p>
            <div className="login-cmd"><code>{LINK_COMMAND}</code><Button variant="ghost" small onClick={() => void copy(LINK_COMMAND)}>{copied ? "Copied" : "Copy"}</Button></div>
            <p>With Docker, use <span className="inline-code">docker</span> in place of <span className="inline-code">podman</span>.</p>
          </div>
          <div className="sr-note">The token stays in this browser tab only. Closing the tab forgets it.</div>
        </div>
      </form>
    </main>
  );
}
