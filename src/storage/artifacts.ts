import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { CHIRON_DIR } from "../core/version.js";
import type { ArtifactRef } from "../domain/schema.js";
import { ensureDir, resolveInside, sha256File, toProjectRel } from "./fsafe.js";
import { assertNotSecretLike, DEFAULT_MAX_BYTES, HARD_MAX_BYTES, inspectFile } from "./inspect.js";
import type { Project, Runtime } from "./project.js";

export interface ArtifactSpec {
  path: string;
  allow_external?: boolean | undefined;
  preserve?: boolean | undefined;
  git_commit?: string | undefined;
  mime_type?: string | undefined;
  accept_unverified?: boolean | undefined;
  allow_large?: boolean | undefined;
}

const snapshotRel = (sha: string) => `${CHIRON_DIR}/snapshots/${sha.slice(0, 2)}/${sha}`;

/** Locate a recorded artifact on disk (relative → inside project, absolute → as recorded). */
async function locate(p: Project, ref: Pick<ArtifactRef, "path" | "external">): Promise<string> {
  return ref.external ? ref.path : resolveInside(p.root, ref.path);
}

/**
 * Hash a learner file as it is right now and return a pointer to it. The file is only read.
 * Bytes are copied (read-only, content-addressed) only when `preserve` is set.
 */
export async function captureArtifact(rt: Runtime, p: Project, spec: ArtifactSpec, info?: { pages?: number }): Promise<ArtifactRef> {
  let abs: string;
  let external = false;
  let recorded: string;
  if (path.isAbsolute(spec.path)) {
    const real = await fs.realpath(spec.path).catch(() => { throw new ChironError("NOT_FOUND", `file not found: ${spec.path}`); });
    if (real === p.root || real.startsWith(p.root + path.sep)) {
      recorded = toProjectRel(p.root, real);
      abs = await resolveInside(p.root, recorded);
      if ((await fs.lstat(spec.path)).isSymbolicLink()) throw new ChironError("SYMLINK_REFUSED", `refusing to follow a symlink: ${spec.path}`);
    } else {
      if (rt.projectFilesOnly) throw new ChironError("EXTERNAL_NOT_ALLOWED", `this server reads only files inside the project: ${spec.path}`, "Copy the file into the project and pass that path, or record it from a local session.");
      if (!spec.allow_external) throw new ChironError("EXTERNAL_NOT_ALLOWED", `file is outside the project root: ${spec.path}`, "Only read it if the user explicitly approved this file: pass allow_external=true.");
      if ((await fs.lstat(spec.path)).isSymbolicLink()) throw new ChironError("SYMLINK_REFUSED", `refusing to follow a symlink: ${spec.path}`);
      external = true;
      abs = real;
      recorded = real;
    }
  } else {
    recorded = spec.path.split(path.sep).join("/");
    abs = await resolveInside(p.root, recorded);
  }
  if (!external && (recorded === CHIRON_DIR || recorded.startsWith(CHIRON_DIR + "/"))) {
    throw new ChironError("INVALID_INPUT", `artifacts cannot live inside ${CHIRON_DIR}/: ${recorded}`, "Reference the learner's own working file.");
  }
  assertNotSecretLike(external ? abs : path.join(...recorded.split("/")));
  let st;
  try { st = await fs.lstat(abs); } catch { throw new ChironError("NOT_FOUND", `file not found: ${recorded}`); }
  if (st.isSymbolicLink()) throw new ChironError("SYMLINK_REFUSED", `refusing to follow a symlink: ${recorded}`);
  if (!st.isFile()) throw new ChironError("INVALID_INPUT", `not a regular file: ${recorded}`);
  if (st.size > HARD_MAX_BYTES) throw new ChironError("FILE_TOO_LARGE", `file exceeds the hard limit: ${recorded}`);
  if (st.size > DEFAULT_MAX_BYTES && !spec.allow_large) throw new ChironError("FILE_TOO_LARGE", `file is ${st.size} bytes (limit ${DEFAULT_MAX_BYTES})`, "Pass allow_large=true if intended.");
  const insp = await inspectFile(abs, spec.mime_type, spec.accept_unverified ?? false, st.size);
  if (info && insp.pages !== undefined) info.pages = insp.pages;
  let { sha256, bytes } = await sha256File(abs);
  let snapshot: string | undefined;
  if (spec.preserve) {
    const tmpRel = `${CHIRON_DIR}/snapshots/.incoming-${randomBytes(6).toString("hex")}`;
    await ensureDir(p.root, `${CHIRON_DIR}/snapshots`);
    const tmp = await resolveInside(p.root, tmpRel);
    await fs.copyFile(abs, tmp, (await import("node:fs")).constants.COPYFILE_EXCL);
    try {
      const h = await sha256File(tmp); // the copied bytes are the authority
      sha256 = h.sha256;
      bytes = h.bytes;
      await ensureDir(p.root, path.posix.dirname(snapshotRel(sha256)));
      const dest = await resolveInside(p.root, snapshotRel(sha256));
      await fs.chmod(tmp, 0o444);
      await fs.link(tmp, dest).catch((e: NodeJS.ErrnoException) => { if (e.code !== "EEXIST") throw e; });
      snapshot = sha256;
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
  return {
    path: recorded,
    external,
    sha256,
    bytes,
    mime_type: insp.mime_type,
    observed_at: iso(rt.clock.now()),
    ...(spec.git_commit ? { git_commit: spec.git_commit } : {}),
    ...(snapshot ? { snapshot } : {}),
    warnings: insp.warnings,
  };
}

export type Currency = "current" | "changed" | "missing" | "unreadable";
export interface ArtifactView extends ArtifactRef {
  currency: Currency;
  open_path: string;
  /** Can the recorded version still be recovered (preserved snapshot or git commit)? */
  recoverable: boolean;
  snapshot_path?: string;
}

/** Compare the file on disk with the recorded hash. A mismatch marks the record historical, nothing is rewritten. */
export async function viewArtifact(p: Project, ref: ArtifactRef): Promise<ArtifactView> {
  let currency: Currency = "unreadable";
  let open = ref.external ? ref.path : path.join(p.root, ...ref.path.split("/"));
  try {
    const abs = await locate(p, ref);
    open = abs;
    try { await fs.lstat(abs); } catch { currency = "missing"; }
    if (currency !== "missing") {
      const h = await sha256File(abs);
      currency = h.sha256 === ref.sha256 ? "current" : "changed";
    }
  } catch { currency = "unreadable"; }
  let snapshotOk = false;
  let snapAbs: string | undefined;
  if (ref.snapshot) {
    snapAbs = path.join(p.root, ...snapshotRel(ref.snapshot).split("/"));
    snapshotOk = await fs.stat(snapAbs).then(() => true, () => false);
  }
  return { ...ref, currency, open_path: open, recoverable: snapshotOk || !!ref.git_commit, ...(snapAbs && snapshotOk ? { snapshot_path: snapAbs } : {}) };
}
