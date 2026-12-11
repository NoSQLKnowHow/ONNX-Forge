export type Verdict = "eligible" | "eligible_with_warnings" | "not_eligible";
export type CheckStatus = "pass" | "warn" | "block" | "pending";

export interface Check {
  key: string;
  title: string;
  status: CheckStatus;
  detail: string;
  link_text?: string;
  link_url?: string;
}

/** One Python file a model's custom code would load (from the model's auto_map). */
export interface CodeFile {
  file: string;
  /** The model the file lives in: this model, or another one its config points to. */
  model: string;
  /** True when the file is in the checked model itself. Neither kind is pinned: conversion fetches the latest version. */
  this_model: boolean;
  revision: string;
  url: string;
  history_url: string;
  classes: string[];
  roles: string[];
}

export interface Report {
  model_id: string;
  revision: string;
  author: string | null;
  license: string | null;
  downloads: number;
  likes: number;
  last_modified: string | null;
  /** When the server stored this check (only on reports from GET /api/checked). */
  checked_at?: string;
  hf_url: string;
  verdict: Verdict;
  requires_opt_in: boolean;
  /** Present on reports from this version on; older saved reports lack it. */
  custom_code?: CodeFile[];
  preconfigured: boolean | null;
  tokenizer: {
    class: string | null;
    family: string | null;
    inferred: boolean;
    supported_families: string[];
    docs_url: string;
    docs_last_verified: string;
  };
  estimates: { dimensions: number | null; max_tokens: number | null; size_bytes: number | null; do_lower_case: boolean | null };
  recommended_quantization: "none" | "int8";
  checks: Check[];
}

export interface FeaturedModel {
  id: string;
  summary: string;
}

export interface Session {
  ok: boolean;
  version: string;
  converter: "oml" | "mock";
  mock: boolean;
  preconfigured_known: boolean;
  source_url: string;
  running_job: string | null;
  retention_count: number; // bundles kept on disk
}

export interface Settings {
  /** "system" follows the browser's (and so the operating system's) light or dark preference. */
  theme: ThemeChoice;
  proxy_url: string;
  hf_token_set: boolean;
  hf_token_hint: string;
  /** Download cache limit in GB (1024-based, like formatBytes). 0 means no limit. */
  cache_limit_gb: number;
  /** The connection last used by the result screen's Database import tab. Passwords are never stored. */
  db_import: { dsn: string; user: string };
}

export interface CacheUsage {
  bytes: number;
  models: number;
  limit_bytes: number;
  freed_bytes?: number;
}

export interface ConversionRequest {
  model_id: string;
  target_name: string;
  max_sequence_length: number;
  normalize: boolean;
  quantization: "none" | "int8";
  external_data: boolean;
  distance_metric: string;
  do_lower_case: boolean;
  languages: string[];
  smoke_text: string;
  trust_remote_code: boolean;
}

export type StepStatus = "pending" | "running" | "done" | "error" | "cancelled";
export interface Step {
  key: string;
  label: string;
  status: StepStatus;
  started_at: string | null;
  ended_at: string | null;
}

export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface Smoke {
  status: "passed" | "skipped" | "failed";
  dimensions?: number;
  norm?: number;
  latency_ms?: number;
  reason?: string;
}

export interface JobResult {
  bundle_name: string;
  bundle_bytes: number;
  bundle_sha256: string;
  artifact_name: string;
  artifact_bytes: number;
  artifact_sha256: string;
  dimensions: number | null;
  dimensions_source: string;
  smoke: Smoke;
  /** The single load_model.sql of conversions made before the guide existed. */
  sql?: string;
  /** One SQL script per guide target, keyed by file name (load_model_onprem.sql, load_model_adb.sql). */
  scripts?: Record<string, string>;
  /** Step-by-step load instructions. Missing on conversions made before the guide existed. */
  guide?: LoadGuide;
}

export interface GuideStep {
  title: string;
  who: string;
  text: string;
  code: string;
  lang: "sql" | "shell" | "";
  links: { label: string; url: string }[];
}

export interface LoadGuide {
  /**
   * `script` names the target's SQL file in the bundle (absent in the first version of the guide).
   * `tested` says what has been run against a real database (absent on conversions made before it existed).
   */
  targets: { id: string; label: string; detail: string; script?: string; tested?: string; steps: GuideStep[] }[];
  /** Values the user can type once; each replaces its token in the steps of the targets it lists. */
  fields: { token: string; label: string; targets: string[] }[];
}

/** What POST /api/conversions/{id}/import returns when the import worked. */
export interface DbImportResult {
  ok: boolean;
  model_name: string;
  backup_name: string | null;
  dimensions: number;
  steps: string[];
}

export interface Job {
  id: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  status: JobStatus;
  request: ConversionRequest;
  eligibility: Report;
  mock: boolean;
  steps: Step[];
  error: { code: string; message: string } | null;
  result: JobResult | null;
  bundle_deleted: boolean;
  db_import: { status: string; at: string; message?: string; model_name?: string; backup_name?: string | null; dimensions?: number; steps?: string[] } | null;
}

export interface JobEvent {
  seq: number;
  ts: string;
  type: "log" | "step" | "done";
  level?: "INFO" | "OK" | "WARN" | "ERROR";
  msg?: string;
  key?: string;
  status?: string;
}

export type ThemeChoice = "system" | "light" | "dark";
