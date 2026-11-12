declare const __CHIRON_VERSION__: string;
export const VERSION: string = typeof __CHIRON_VERSION__ === "string" ? __CHIRON_VERSION__ : "0.0.0-dev";

/** Schema tags of the YAML documents Chiron writes. Unknown versions are rejected, never rewritten. */
export const SCHEMAS = {
  project: "chiron.project/v1",
  competencies: "chiron.competencies/v1",
  activity: "chiron.activity/v2",
  activity_close: "chiron.activity_close/v1",
  attempt: "chiron.attempt/v2",
  attempt_supersede: "chiron.attempt_supersede/v1",
  assessment: "chiron.assessment/v2",
  review: "chiron.review/v2",
  rediscovery: "chiron.rediscovery/v1",
  registry: "chiron.registry/v1",
  goal: "chiron.goal/v1",
  session: "chiron.session/v1",
  session_end: "chiron.session_end/v1",
  item: "chiron.item/v1",
  hint: "chiron.hint/v1",
  lab: "chiron.lab/v1",
  evidence: "chiron.evidence/v1",
} as const;

/** Older tags that are still read (through adapters) but never written. */
export const LEGACY_SCHEMAS = {
  activity: "chiron.activity/v1",
  attempt: "chiron.attempt/v1",
  assessment: "chiron.assessment/v1",
  review: "chiron.review/v1",
} as const;
export const CHIRON_DIR = ".chiron";
