import * as fsp from "node:fs/promises";
import { parseDocument, stringify } from "yaml";
import type { z } from "zod";
import { ChironError } from "../core/errors.js";

const MAX_YAML_BYTES = 2 * 1024 * 1024;

/** Parse YAML with the plain core schema only: no custom tags, no duplicate keys, bounded aliases. */
export function parseYamlText(text: string, label: string): unknown {
  const doc = parseDocument(text, { schema: "core", uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length) throw new ChironError("CORRUPT_RECORD", `${label}: invalid YAML (${doc.errors[0]!.message})`);
  if (doc.warnings.length) throw new ChironError("CORRUPT_RECORD", `${label}: unsupported YAML construct (${doc.warnings[0]!.message})`);
  return doc.toJS({ maxAliasCount: 10 });
}

export async function readYamlFile(abs: string, label: string): Promise<unknown> {
  const st = await fsp.stat(abs);
  if (st.size > MAX_YAML_BYTES) throw new ChironError("CORRUPT_RECORD", `${label}: file is larger than ${MAX_YAML_BYTES} bytes`);
  return parseYamlText(await fsp.readFile(abs, "utf8"), label);
}

export function stringifyYaml(value: unknown): string {
  return stringify(value, { lineWidth: 0, indent: 2 });
}

/** Validate a parsed document; wrong `schema:` tag becomes UNSUPPORTED_SCHEMA, everything else CORRUPT_RECORD. */
export function validateRecord<T extends z.ZodTypeAny>(schema: T, raw: unknown, label: string, expectedTag: string): z.infer<T> {
  const tag = raw && typeof raw === "object" ? (raw as Record<string, unknown>)["schema"] : undefined;
  if (tag !== expectedTag) {
    throw new ChironError("UNSUPPORTED_SCHEMA", `${label}: schema ${JSON.stringify(tag)} is not supported (expected ${expectedTag})`, "Upgrade Chiron or leave this file untouched; it was not modified.");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new ChironError("CORRUPT_RECORD", `${label}: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}
