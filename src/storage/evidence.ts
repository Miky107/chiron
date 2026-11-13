import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { SCHEMAS } from "../core/version.js";
import { EVIDENCE_KINDS, type Evidence } from "../domain/schema.js";
import { captureArtifact } from "./artifacts.js";
import { newId, PREFIX } from "./ids.js";
import { loadState } from "./load.js";
import { persist, type Ctx } from "./records.js";

type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export interface EvidenceInput {
  path: string;
  kind?: EvidenceKind | undefined;
  attempt_id?: string | undefined;
  activity_id?: string | undefined;
  allow_external?: boolean | undefined;
  preserve?: boolean | undefined;
  accept_unverified?: boolean | undefined;
  allow_large?: boolean | undefined;
  transcription_text?: string | undefined;
  transcription_by?: "agent" | "learner" | "tool" | undefined;
  transcription_fidelity?: "verbatim" | "partial" | "summary" | undefined;
  unreadable_regions?: string[] | undefined;
  note?: string | undefined;
}

function kindOf(mime: string | undefined, p: string): EvidenceKind {
  if (mime === "application/pdf") return "pdf";
  if (mime?.startsWith("image/")) return "image";
  if (mime?.startsWith("audio/")) return "audio";
  if (p.toLowerCase().endsWith(".ipynb")) return "notebook";
  if (mime?.startsWith("text/") || /\.(md|txt|tex)$/i.test(p)) return "text";
  return "other";
}

/**
 * Attach a learner file that is not plain text (a PDF of handwritten work, a photo, a notebook) to an attempt
 * or activity, pinned by hash, with an honest transcription: who made it, how faithful it is, and what could
 * not be read (LEARNING_SCIENCE.md §14: an assessment is only as good as what was actually read).
 */
export async function addEvidence(ctx: Ctx, i: EvidenceInput) {
  const st = await loadState(ctx, ["activity", "attempt", "evidence"]);
  let activityId = i.activity_id;
  if (i.attempt_id) {
    const at = st.attempts.find((a) => a.id === i.attempt_id);
    if (!at) throw new ChironError("NOT_FOUND", `attempt ${i.attempt_id} not found`);
    if (activityId && at.activity_id !== activityId) throw new ChironError("INVALID_INPUT", `attempt ${at.id} belongs to activity ${at.activity_id}`);
    activityId = at.activity_id;
  } else if (activityId && !st.activitys.some((a) => a.id === activityId)) throw new ChironError("NOT_FOUND", `activity ${activityId} not found`);
  if (!i.transcription_text && (i.transcription_fidelity || i.transcription_by || i.unreadable_regions?.length)) {
    throw new ChironError("INVALID_INPUT", "transcription_by, transcription_fidelity and unreadable_regions describe a transcription: pass transcription_text too");
  }
  if (i.transcription_text && !i.transcription_fidelity) {
    throw new ChironError("INVALID_INPUT", "a transcription needs transcription_fidelity (verbatim, partial or summary)", "Say honestly how complete the transcription is.");
  }
  const regions = i.unreadable_regions ?? [];
  if (i.transcription_fidelity === "verbatim" && regions.length) {
    throw new ChironError("INVALID_INPUT", "a verbatim transcription cannot have unreadable regions", "Use transcription_fidelity: partial.");
  }

  const info: { pages?: number } = {};
  const artifact = await captureArtifact(ctx.rt, ctx.project, { path: i.path, allow_external: i.allow_external, preserve: i.preserve, accept_unverified: i.accept_unverified, allow_large: i.allow_large }, info);
  const same = st.evidences.filter((e) => e.artifact.sha256 === artifact.sha256);
  const dup = same.find((e) => (!i.attempt_id || e.attempt_id === i.attempt_id) && (!activityId || e.activity_id === activityId)
    && (!i.transcription_text || e.transcription?.text === i.transcription_text));
  if (dup) {
    return { ...view(dup), existing: true, warnings: [`this file is already recorded as evidence ${dup.id} (${dup.artifact.path}); returned that record instead of adding a second one`] };
  }
  const detected = kindOf(artifact.mime_type, artifact.path);
  const warnings = [...artifact.warnings];
  if (i.kind && i.kind !== detected && detected !== "other") warnings.push(`kind ${i.kind} given, but the file looks like ${detected}`);
  const kind = i.kind ?? detected;
  if ((kind === "pdf" || kind === "image") && !i.transcription_text) {
    warnings.push("no transcription: before assessing, read the file and record what was legible (an unread file is inconclusive, never a fail)");
  }
  if (kind === "pdf" && info.pages === undefined && !artifact.warnings.some((w) => w.startsWith("not a valid PDF"))) warnings.push("page count unknown (compressed page tree): check every page was read");
  if (same.length) warnings.push(`same file as evidence ${same.map((e) => e.id).join(", ")}: this record adds the new link or transcription`);
  if (!i.attempt_id && !activityId) warnings.push("not linked to an attempt or activity: it will not count as evidence for any competency");

  const rec: Evidence = {
    schema: SCHEMAS.evidence, id: newId(PREFIX.evidence, ctx.rt.clock), project_id: ctx.project.meta.id, kind, artifact,
    ...(i.attempt_id ? { attempt_id: i.attempt_id } : {}), ...(activityId ? { activity_id: activityId } : {}),
    ...(info.pages !== undefined ? { pages: info.pages } : {}),
    ...(i.transcription_text ? { transcription: { text: i.transcription_text, by: i.transcription_by ?? "agent", fidelity: i.transcription_fidelity!, unreadable_regions: regions } } : {}),
    ...(i.note ? { note: i.note } : {}), created_at: iso(ctx.rt.clock.now()),
  };
  const saved = await persist(ctx, "evidence", rec);
  return { ...view(saved), warnings };
}

function view(e: Evidence) {
  return { evidence_id: e.id, kind: e.kind, artifact: e.artifact, ...(e.pages !== undefined ? { pages: e.pages } : {}), ...(e.activity_id ? { activity_id: e.activity_id } : {}), ...(e.transcription ? { transcription: e.transcription } : {}) };
}
