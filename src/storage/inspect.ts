import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { ChironError } from "../core/errors.js";

export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
export const HARD_MAX_BYTES = 1024 * 1024 * 1024;

const EXT_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".tex": "application/x-tex",
  ".json": "application/json",
  ".csv": "text/csv",
  ".ipynb": "application/x-ipynb+json",
  ".py": "text/x-python",
  ".rs": "text/x-rust",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cc": "text/x-c++",
  ".cpp": "text/x-c++",
  ".go": "text/x-go",
  ".js": "text/javascript",
  ".ts": "text/typescript",
  ".java": "text/x-java",
  ".hs": "text/x-haskell",
  ".ml": "text/x-ocaml",
  ".jl": "text/x-julia",
  ".mlir": "text/x-mlir",
  ".sh": "text/x-shellscript",
  ".patch": "text/x-diff",
  ".diff": "text/x-diff",
  ".log": "text/plain",
  ".xml": "application/xml",
  ".zip": "application/zip",
};

const SECRET_SEGMENTS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".netrc", ".npmrc", ".pypirc"]);
const SECRET_NAMES = /^(id_(rsa|dsa|ecdsa|ed25519)|\.env(\..*)?|credentials(\.json)?|.*\.(pem|key|p12|pfx|kdbx))$/i;

export function assertNotSecretLike(abs: string): void {
  const parts = abs.split(path.sep);
  const name = parts[parts.length - 1] ?? "";
  if (parts.some((p) => SECRET_SEGMENTS.has(p)) || SECRET_NAMES.test(name)) {
    throw new ChironError("UNSAFE_SOURCE", `refusing to record a credential-like file: ${name}`, "Practice artifacts only. Rename/copy it deliberately if this is a false positive.");
  }
}

export function sniffMime(head: Buffer): string | undefined {
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return undefined;
}

export interface Inspection {
  mime_type: string;
  warnings: string[];
  /** Page count of a PDF, when it could be read from uncompressed page objects or the page tree. */
  pages?: number;
}

/** Count PDF pages: `/Type /Page` objects, else the largest `/Count` of a page tree. Undefined when unknown. */
export function pdfPageCount(body: string): number | undefined {
  const leaves = body.match(/\/Type\s*\/Page\b/g)?.length ?? 0;
  if (leaves > 0) return leaves;
  const counts = [...body.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map((m) => Number(m[1] ?? m[2]));
  return counts.length ? Math.max(...counts) : undefined;
}

/** Inspect a source file's type. Throws INVALID_PDF for PDFs that fail structural checks unless `acceptUnverified`. */
export async function inspectFile(abs: string, declaredMime: string | undefined, acceptUnverified: boolean, size: number): Promise<Inspection> {
  const fh = await fsp.open(abs, "r");
  let head: Buffer;
  let tail = Buffer.alloc(0);
  try {
    head = Buffer.alloc(Math.min(size, 4096));
    await fh.read(head, 0, head.length, 0);
    if (size > 0) {
      const n = Math.min(size, 4096);
      tail = Buffer.alloc(n);
      await fh.read(tail, 0, n, size - n);
    }
  } finally {
    await fh.close();
  }
  const ext = path.extname(abs).toLowerCase();
  const byExt = EXT_MIME[ext];
  const sniffed = sniffMime(head);
  const warnings: string[] = [];
  let pages: number | undefined;
  let mime = declaredMime ?? sniffed ?? byExt ?? "application/octet-stream";
  if (declaredMime && sniffed && declaredMime !== sniffed) warnings.push(`declared mime ${declaredMime} differs from detected ${sniffed}`);
  if (!declaredMime && sniffed && byExt && sniffed !== byExt) {
    warnings.push(`extension suggests ${byExt} but content looks like ${sniffed}; using ${sniffed}`);
    mime = sniffed;
  }
  if (size === 0) warnings.push("file is empty");

  const claimsPdf = mime === "application/pdf" || byExt === "application/pdf";
  if (claimsPdf) {
    const headerOk = head.subarray(0, 1024).includes("%PDF-");
    if (!headerOk) {
      if (!acceptUnverified) {
        throw new ChironError("INVALID_PDF", "file claims to be a PDF but has no %PDF- header", "Re-export the PDF from the note-taking app, or pass accept_unverified=true to store it as-is with a warning.");
      }
      warnings.push("not a valid PDF: missing %PDF- header; content cannot be assumed readable");
      mime = declaredMime ?? "application/octet-stream";
    } else {
      if (!tail.includes("%%EOF")) {
        if (!acceptUnverified) {
          throw new ChironError("INVALID_PDF", "PDF is truncated or incomplete (no %%EOF trailer)", "Re-export or re-sync the file, or pass accept_unverified=true to store it with a warning.");
        }
        warnings.push("PDF has no %%EOF trailer: possibly truncated; some pages may be unreadable");
      }
      if (size <= 64 * 1024 * 1024) {
        const body = (await fsp.readFile(abs)).toString("latin1");
        if (body.includes("/Encrypt")) warnings.push("PDF is encrypted; content may be unreadable without the password");
        pages = pdfPageCount(body);
        if (!/\/Type\s*\/Page\b|\/Type\s*\/Pages\b|\/ObjStm/.test(body)) warnings.push("no page objects found: PDF may be empty or image-only; text and handwriting extraction is not guaranteed");
      }
    }
  } else if (mime.startsWith("image/") && !sniffed && byExt?.startsWith("image/") && mime !== "image/svg+xml" && mime !== "image/heic") {
    warnings.push("image extension but content signature not recognized");
  }
  return { mime_type: mime, warnings, ...(pages !== undefined ? { pages } : {}) };
}
