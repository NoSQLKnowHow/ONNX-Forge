import { normNote } from "./format";
import type { Job } from "./types";

/** The headline claims only what this run measured; anything open is said in a yellow box, never under a tick. */
export function whatWasProved(job: Job): { title: string; next: string; proved: boolean; check?: { title: string; text: string } } {
  const { smoke } = job.result!;
  const load = "Import it straight into your database below, or download it and follow the manual steps.";
  if (job.mock) return { title: "Your placeholder bundle is ready", next: "It is for trying out the screens and can't be loaded into Oracle.", proved: false };
  if (job.bundle_deleted) return { title: "Converted, but the bundle is no longer on disk", next: "The record, the script and the test results are still here.", proved: false };
  if (smoke.status !== "passed") {
    return {
      title: "Converted, but not test-run", next: load, proved: false,
      check: {
        title: "The test sentence could not be run on this model here",
        text: "The bundle was written, but no vector came out of it yet, so its dimensions below are an estimate. After loading, run the smoke test in the script and check the vector's length.",
      },
    };
  }
  if (job.request.normalize && !normNote(smoke.norm, true).ok) {
    return {
      title: "Converted, with one thing to check", next: load, proved: false,
      check: {
        title: "The vectors are not unit length",
        text: `You asked for L2 normalization, but the test vector's length is ${smoke.norm}, not 1. The converted model may not be normalizing: check it before you rely on its distances.`,
      },
    };
  }
  return { title: "Your model is ready for Oracle", next: load, proved: true };
}

/** True when this run gave a real bundle whose vectors came out as asked. Only then do the screens say "ready". */
export function isReady(job: Job): boolean {
  return job.status === "completed" && job.result !== null && whatWasProved(job).proved;
}
