import { z } from "zod";
import { resolveProject, type Runtime } from "../storage/project.js";
import * as store from "../storage/store.js";

/** A check that ran but gave no time is taken to have run when it is recorded. */
export function withCheckTimes<T extends { checks: { status: string; performed_at?: string }[] }>(body: T, now: string): T {
  return { ...body, checks: body.checks.map((c) => (c.status === "not_run" || c.performed_at ? c : { ...c, performed_at: now })) };
}

export interface Annotations { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
export interface InvokeOpts { discover: boolean }
export interface Tool {
  name: string;
  title: string;
  description: string;
  shape: z.ZodRawShape;
  annotations: Annotations;
  run(rt: Runtime, args: any, opts: InvokeOpts): Promise<unknown>;
}

export const selector = {
  project_root: z.string().min(1).optional().describe("Absolute path of the Chiron project directory (contains .chiron/)."),
  project: z.string().min(1).optional().describe("Registered project id or alias (see chiron_project_register)."),
};
export const artifactSpec = z.object({
  path: z.string().min(1).describe("File path, relative to the project root or absolute. The file is hashed in place, never moved."),
  allow_external: z.boolean().optional().describe("Permit a path outside the project root. Only with the user's explicit permission; refused over HTTP."),
  preserve: z.boolean().optional().describe("Also keep a read-only content-addressed copy under .chiron/snapshots (opt-in)."),
  git_commit: z.string().optional(),
  mime_type: z.string().optional(),
  accept_unverified: z.boolean().optional().describe("Record a file whose type could not be verified (e.g. a PDF that fails validation)."),
  allow_large: z.boolean().optional(),
}).strict();
export const artifacts = z.array(artifactSpec).max(20).default([]);

export const read: Annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const append: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
export const idem: Annotations = { ...append, idempotentHint: true };

export async function ctx(rt: Runtime, a: { project_root?: string; project?: string }, o: InvokeOpts): Promise<store.Ctx> {
  return { rt, project: await resolveProject(rt, a, { discover: o.discover }) };
}
export const tool = <S extends z.ZodRawShape>(t: Omit<Tool, "shape" | "run"> & { shape: S; run: (rt: Runtime, a: z.infer<z.ZodObject<S>>, o: InvokeOpts) => Promise<unknown> }): Tool => t as unknown as Tool;
export const withSel = <S extends z.ZodRawShape>(s: S) => ({ ...selector, ...s });

