import { useState, type FormEvent } from "react";
import { Button, Callout, OracleO } from "../components/ui";

/** Why the last sign-in failed. The title says whose problem it is: the token, or reaching the server. */
export interface LoginError {
  title: string;
  message: string;
}

export function Login({ error, onSubmit }: { error: LoginError | null; onSubmit: (token: string) => void }) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };
  return (
    <div className="login-wrap">
      <form className="login" onSubmit={submit}>
        <div className="strip" />
        <div className="login-body">
          <div className="login-brand"><OracleO /><span>ONNX Forge</span></div>
          <div className="login-help">
            <p>
              Open the sign-in link ONNX Forge gives you, or paste its access token below (the part after{" "}
              <span className="inline-code">#token=</span>). To show the link, run this in the <b>ONNX-Forge</b> folder on the machine
              where it runs:
            </p>
            <code className="login-cmd">podman compose exec onnx-forge python -m onnx_forge link</code>
            <p>
              With Docker, use <span className="inline-code">docker</span> in place of <span className="inline-code">podman</span>. The link stays the same across restarts.
            </p>
          </div>
          {error && <Callout kind="danger" title={error.title}>{error.message}</Callout>}
          <div className="field">
            <div className="field-label">Access token</div>
            <div className="field-input">
              <input type="password" aria-label="Access token" autoComplete="off" autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
            </div>
          </div>
          <Button type="submit" variant="primary" disabled={!value.trim()}>Continue</Button>
          <div className="sr-note">The token stays in this browser tab only. Closing the tab forgets it.</div>
        </div>
      </form>
    </div>
  );
}
