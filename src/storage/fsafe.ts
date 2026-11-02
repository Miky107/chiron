import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { ChironError } from "../core/errors.js";

/**
 * Resolve a project-relative POSIX path to an absolute one, guaranteeing the result
 * stays inside `root` — lexically AND after resolving symlinks of every existing
 * component. The leaf may not exist yet (for writes).
 */
export async function resolveInside(
  root: string,
  rel: string,
): Promise<string> {
  if (
    rel.includes("\0") ||
    path.isAbsolute(rel) ||
    rel.split(/[\\/]/).includes("..")
  ) {
    throw new ChironError(
      "PATH_ESCAPE",
      `path is not a safe project-relative path: ${rel}`,
    );
  }
  const realRoot = await fsp.realpath(root);
  const abs = path.resolve(realRoot, rel);
  if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) {
    throw new ChironError("PATH_ESCAPE", `path escapes the project: ${rel}`);
  }
  // Walk components: any existing symlink is refused outright (no escape, no surprises).
  let cur = realRoot;
  for (const part of path.relative(realRoot, abs).split(path.sep)) {
    if (!part) continue;
    cur = path.join(cur, part);
    let st: fs.Stats;
    try {
      st = await fsp.lstat(cur);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
      throw e;
    }
    if (st.isSymbolicLink()) {
      throw new ChironError(
        "SYMLINK_REFUSED",
        `refusing to follow a symlink inside the project: ${rel}`,
      );
    }
  }
  return abs;
}

export function toProjectRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

export async function ensureDir(root: string, rel: string): Promise<string> {
  const abs = await resolveInside(root, rel);
  await fsp.mkdir(abs, { recursive: true });
  // Re-verify after creation (race against a planted symlink).
  await resolveInside(root, rel);
  return abs;
}

export async function sha256File(
  abs: string,
): Promise<{ sha256: string; bytes: number }> {
  const h = createHash("sha256");
  let bytes = 0;
  for await (const chunk of fs.createReadStream(abs)) {
    h.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { sha256: h.digest("hex"), bytes };
}

export const sha256Text = (s: string): string =>
  createHash("sha256").update(s).digest("hex");

/** Atomic JSON write: temp file in same directory, fsync, rename. Never leaves partial files. */
export async function atomicWriteJson(abs: string, value: unknown): Promise<void> {
  return atomicWriteText(abs, JSON.stringify(value, null, 2) + "\n");
}

/** Atomic text write: temp file in same directory, fsync, rename. */
export async function atomicWriteText(abs: string, data: string): Promise<void> {
  const dir = path.dirname(abs);
  const tmp = path.join(
    dir,
    `.${path.basename(abs)}.tmp-${randomBytes(6).toString("hex")}`,
  );
  const fh = await fsp.open(tmp, "wx", 0o644);
  try {
    await fh.writeFile(data, "utf8");
    await fh.sync();
  } catch (e) {
    await fh.close().catch(() => {});
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  await fh.close();
  try {
    await fsp.rename(tmp, abs);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

/** Create a new JSON file; fails with DUPLICATE_ID if it already exists. */
export async function createTextExclusive(abs: string, data: string): Promise<void> {
  try {
    await fsp.lstat(abs);
    throw new ChironError(
      "DUPLICATE_ID",
      `record already exists: ${path.basename(abs)}`,
    );
  } catch (e) {
    if (e instanceof ChironError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  await atomicWriteText(abs, data);
}

/** Copy `src` to `dest` without ever overwriting; result is read-only. Atomic via hard-link. */
export async function copyNoClobber(src: string, dest: string): Promise<void> {
  const dir = path.dirname(dest);
  const tmp = path.join(
    dir,
    `.${path.basename(dest)}.tmp-${randomBytes(6).toString("hex")}`,
  );
  await fsp.copyFile(src, tmp, fs.constants.COPYFILE_EXCL);
  try {
    await fsp.chmod(tmp, 0o444);
    await fsp.link(tmp, dest); // fails with EEXIST rather than clobbering
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

/** Per-record advisory lock (O_EXCL), with stale-lock recovery. */
export async function withLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const STALE_MS = 30_000;
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      const fh = await fsp.open(lockPath, "wx");
      await fh.writeFile(String(process.pid));
      await fh.close();
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        const st = await fsp.stat(lockPath);
        if (Date.now() - st.mtimeMs > STALE_MS) {
          await fsp.rm(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline)
        throw new ChironError(
          "LOCKED",
          "record is locked by another process",
          "retry shortly",
        );
      await new Promise((r) => setTimeout(r, 40));
    }
  }
  try {
    return await fn();
  } finally {
    await fsp.rm(lockPath, { force: true });
  }
}

export function safeFilename(name: string): string {
  const base = path.basename(name).normalize("NFC");
  const cleaned = base
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, "_")
    .replace(/^\.+/, "_")
    .slice(0, 160);
  return cleaned || "file";
}
