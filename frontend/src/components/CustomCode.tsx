import type { CodeFile } from "../lib/types";
import * as docs from "../lib/docs";
import { Help } from "./ui";

/** Where custom code runs and what it can reach, in one place so both screens say the same thing. */
export const WHERE_IT_RUNS =
  "It runs once, during conversion, inside the ONNX Forge container: on your laptop if you run ONNX Forge there, otherwise on the server that runs it. " +
  "It never runs in your browser, and never in the Oracle database: the ONNX file you load there holds no Python.";

export const WHAT_IT_CAN_REACH =
  "It is not sandboxed. It runs as ONNX Forge's own user, so it can read ONNX Forge's data folder, including your saved Hugging Face token " +
  "and ONNX Forge's sign-in token, and it can connect to the internet. ONNX Forge never stores your database password, so the code can't use it.";

/** The "More info" bubble: why the code exists, where it runs, and how to review it. */
export function CustomCodeMoreInfo({ up = false, right = false }: { up?: boolean; right?: boolean }) {
  return (
    <Help label="More info" up={up} right={right} wide>
      <span className="tip-doc">Why it's needed</span>
      <p>
        Hugging Face's <code>transformers</code> library only knows the model designs built into it. This model uses its own design, so its authors
        publish Python code that describes it: its settings, its network layers, and sometimes its tokenizer. The converter needs that code to load
        the weights and trace the network into an ONNX file.
      </p>
      <span className="tip-doc">Where it runs</span>
      <p>{WHERE_IT_RUNS}</p>
      <span className="tip-doc">What it can reach</span>
      <p>{WHAT_IT_CAN_REACH}</p>
      <span className="tip-doc">How to review it</span>
      <ul>
        <li>Open each file listed and read it. Model code normally just defines classes built from <code>torch</code> layers and math.</li>
        <li>
          Be wary of anything that runs programs or reaches out: <code>subprocess</code>, <code>os.system</code>, <code>socket</code>,{" "}
          <code>requests</code>, <code>urllib</code>, <code>exec</code>, <code>eval</code>, long encoded strings (base64), or reading files, tokens or
          environment variables it has no need for.
        </li>
        <li>
          Check who publishes the model, and look at each file's change history for recent, unexplained edits. The conversion fetches the latest
          version, so review right before you convert.
        </li>
        <li>Hugging Face scans uploads for known malware, which helps but doesn't prove the code is safe.</li>
      </ul>
      <span className="tip-div" />
      <span className="tip-doc">Hugging Face docs</span>
      <p><a href={docs.HF_CUSTOM_MODELS} target="_blank" rel="noopener noreferrer">Loading custom models (trust_remote_code)</a></p>
      <p><a href={docs.HF_BUILDING_CUSTOM_MODELS} target="_blank" rel="noopener noreferrer">How custom model code is written</a></p>
      <p><a href={docs.HF_MALWARE_SCANNING} target="_blank" rel="noopener noreferrer">Malware scanning on the Hub</a></p>
    </Help>
  );
}

/** The files the conversion would run, each with where it comes from and what it is for. */
export function CustomCodeFiles({ files }: { files: CodeFile[] }) {
  if (files.length === 0) return null;
  return (
    <ul className="code-files">
      {files.map((f) => (
        <li key={`${f.model}/${f.file}`} className={f.this_model ? "" : "unpinned"}>
          <a href={f.url} target="_blank" rel="noopener noreferrer"><code>{f.file}</code></a>{" "}
          <span className="muted">
            from{" "}
            {f.this_model ? (
              <>this model, as checked (revision <code>{f.revision.slice(0, 10)}</code>)</>
            ) : (
              <>
                <b>a separate repository</b>, <code>{f.model}</code>
              </>
            )}
          </span>
          <div className="cf-what">
            Defines {f.roles.join("; ")}
            {f.classes.length > 0 && <> (<code>{f.classes.join(", ")}</code>)</>}.{" "}
            <a href={f.history_url} target="_blank" rel="noopener noreferrer">Change history</a>
          </div>
          {f.this_model ? (
            <div className="cf-note">
              The conversion downloads this model at its latest version. If its change history shows edits after this revision, check the model
              again before you convert.
            </div>
          ) : (
            <div className="cf-warn">
              Comes from a separate Hugging Face repository. You don't convert that one; the conversion only downloads this code file from it, at
              its <b>latest version</b>, so it can change after you review it. Review it right before you start.
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
