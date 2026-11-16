/**
 * Reads a learner's numeric answer the way a teacher would: decimals with a point or a lone comma ("0,5"),
 * fractions ("1/2", "-3/4"), mixed numbers ("1 1/2"), scientific notation ("1e-3", "2×10^3") and a trailing unit.
 */
export interface ParsedNumber { value: number; unit: string }

const NUM = String.raw`[-+]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:e[-+]?\d+)?`;
const FORMS: { re: RegExp; read: (m: RegExpExecArray) => number }[] = [
  { re: new RegExp(String.raw`^([-+]?)(\d+)\s+(\d+)\s*/\s*(\d+)`), read: (m) => (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3]) / Number(m[4])) },
  { re: new RegExp(String.raw`^(${NUM})\s*/\s*(${NUM})`, "i"), read: (m) => num(m[1]!) / num(m[2]!) },
  { re: new RegExp(String.raw`^(${NUM})\s*(?:[x×*·]|\\times)\s*10\s*\^\s*\{?([-+]?\d+)\}?`, "i"), read: (m) => num(m[1]!) * 10 ** Number(m[2]) },
  { re: new RegExp(String.raw`^(${NUM})`, "i"), read: (m) => num(m[1]!) },
];

/** A lone comma is a decimal separator ("0,5"); commas grouping thousands ("1,000") are not supported on purpose. */
function num(s: string): number { return Number(s.replace(",", ".")); }

export const normalizeUnit = (u: string): string => u.replace(/\s+/g, "").replace(/\*\*/g, "^").replace(/²/g, "^2").replace(/³/g, "^3").toLowerCase();

export function parseNumber(raw: string): ParsedNumber | undefined {
  const s = raw.trim().replace(/[−–]/g, "-");
  if (!s) return undefined;
  for (const f of FORMS) {
    const m = f.re.exec(s);
    if (!m) continue;
    const value = f.read(m);
    const unit = s.slice(m[0].length).trim();
    if (!Number.isFinite(value) || (unit && !/^[\p{L}°%µΩ/^·*()\s\d²³-]+$/u.test(unit))) return undefined;
    return { value, unit: normalizeUnit(unit) };
  }
  return undefined;
}
