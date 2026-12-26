import { useApp } from "../app-context";
import { formatBytes, formatDate, precision } from "../lib/format";
import { useRouter } from "../lib/router";
import type { Job } from "../lib/types";

const variant = (j: Job) => [j.request.quantization, j.request.external_data, j.request.normalize, j.request.max_sequence_length].join();

/** This run first, then the newest finished run of the same model for each other combination of settings. */
export function sameModel(job: Job, jobs: Job[], most = 3): Job[] {
  const seen = new Set([variant(job)]);
  const others = jobs
    .filter((j) => j.id !== job.id && j.status === "completed" && j.result && j.mock === job.mock && j.request.model_id === job.request.model_id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .filter((j) => !seen.has(variant(j)) && seen.add(variant(j)));
  return [job, ...others.slice(0, most)];
}

/** What a run's settings add to its precision, where they differ from the run on screen. */
function differs(j: Job, from: Job): string {
  const a = j.request, b = from.request;
  return [
    a.max_sequence_length !== b.max_sequence_length && `${a.max_sequence_length} tokens`,
    a.normalize !== b.normalize && (a.normalize ? "L2 on" : "L2 off"),
    a.external_data !== b.external_data && (a.external_data ? "external data" : "single file"),
  ].filter(Boolean).join(", ");
}

function sizeAgainst(size: number, own: number): string {
  const pct = Math.round((size / own - 1) * 100);
  return pct === 0 ? "same size" : `${Math.abs(pct)}% ${pct < 0 ? "smaller" : "larger"}`;
}

/** The versions made of one model, side by side, so choosing between them doesn't mean opening each in turn. */
export function Runs({ job }: { job: Job }) {
  const { jobs } = useApp();
  const { navigate } = useRouter();
  const runs = sameModel(job, jobs);
  if (runs.length < 2) return null;
  const own = job.result!.artifact_bytes;
  const largest = Math.max(...runs.map((j) => j.result!.artifact_bytes));
  return (
    <section className="content runs" aria-labelledby="runs-h">
      <div className="section">
        <h2 className="section-h" id="runs-h">Your versions of this model</h2>
        <table>
          <thead><tr><th scope="col">Version</th><th scope="col">Model size</th><th scope="col">Latency</th><th scope="col">Norm</th></tr></thead>
          <tbody>
            {runs.map((j) => {
              const r = j.result!, ran = r.smoke.status === "passed" ? r.smoke : null, extra = differs(j, job);
              return (
                <tr key={j.id} className={j === job ? "this" : undefined}>
                  <th scope="row">
                    {j === job ? <b>{precision(j.request.quantization)}</b> : <button type="button" className="linkish plain" onClick={() => navigate(`/jobs/${j.id}`)} aria-label={`Open the ${precision(j.request.quantization)} version from ${formatDate(j.created_at)}`}>{precision(j.request.quantization)}</button>}
                    <span>{j === job ? "this one" : [extra, formatDate(j.created_at)].filter(Boolean).join(" · ")}</span>
                  </th>
                  <td>{formatBytes(r.artifact_bytes)}<i style={{ width: `${Math.max(3, (r.artifact_bytes / largest) * 100)}%` }} />{j !== job && <span>{sizeAgainst(r.artifact_bytes, own)}</span>}</td>
                  <td>{ran ? `${ran.latency_ms} ms` : "not run"}</td>
                  <td>{ran ? ran.norm : "-"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p>Latency is one test sentence on this machine's CPU, so treat it as a rough guide. None of this measures search quality: try both on your own text.</p>
      </div>
    </section>
  );
}
