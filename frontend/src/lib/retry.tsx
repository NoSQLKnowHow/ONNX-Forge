import { useEffect, useRef, useState } from "react";
import { useApp } from "../app-context";
import { api, ApiError } from "./api";
import { dropDraft } from "./draft";
import { useRouter } from "./router";
import type { Job } from "./types";

/** The run whose settings the Configure screen should start from. In this tab's memory only. */
let source: Job | null = null;
export const retrySource = (modelId: string): Job | null => (source?.request.model_id === modelId ? source : null);
export const clearRetry = (): void => { source = null; };

/** Check the model again (it may have changed), then open Configure with an earlier run's settings filled in. */
export function useRetry(job: Job): { retry: () => Promise<void>; busy: boolean; problem: string | null } {
  const { setReport } = useApp();
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const retry = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const report = await api.eligibility(job.request.model_id);
      if (!here.current) return; // the user went somewhere else meanwhile, so leave them there
      source = job;
      dropDraft(job.request.model_id);
      setReport(report);
      navigate(report.verdict === "not_eligible" ? "/models" : "/configure");
    } catch (e) {
      if (!here.current) return;
      setProblem(e instanceof ApiError ? e.message : "The model could not be checked again.");
      setBusy(false);
    }
  };
  return { retry, busy, problem };
}
