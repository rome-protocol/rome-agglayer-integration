// The YAML form of the description: block maps and lists, strings in double quotes (JSON's escapes are YAML's), and a literal block for a text of several plain lines.
// No YAML library is a dependency of the API; this writes only what the description holds (objects, arrays, strings, numbers, booleans, null), and backend/test/openapi.test.ts reads its output back.
import type { Json } from "./spec.js";

const PLAIN_KEY = /^[A-Za-z_][\w-]*$/;
/** Words a YAML 1.1 reader takes for something other than a text, as a bare key. */
const RESERVED_KEY = /^(true|false|null|yes|no|on|off|y|n)$/i;

const key = (k: string): string => (PLAIN_KEY.test(k) && !RESERVED_KEY.test(k) ? k : JSON.stringify(k));

/** A text that can go in a literal block as it is: several lines, none starting or ending with a space, nothing a reader would fold or strip, no final newline (`|-` strips it). */
function blockable(s: string): boolean {
  if (!s.includes("\n") || s.endsWith("\n") || s.startsWith("\n")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\ufeff]/.test(s) || s.includes("\t")) return false;
  return s.split("\n").every((line) => line === "" || (!/^\s/.test(line) && !/\s$/.test(line)));
}

function scalar(v: Json): string {
  return typeof v === "string" ? JSON.stringify(v) : v === null ? "null" : String(v);
}

function write(v: Json, pad: number, out: string[]): void {
  const sp = " ".repeat(pad);
  if (Array.isArray(v)) {
    for (const item of v) {
      if (item !== null && typeof item === "object" && !(Array.isArray(item) ? item.length === 0 : Object.keys(item).length === 0)) {
        out.push(`${sp}-`);
        write(item, pad + 2, out);
      } else out.push(`${sp}- ${Array.isArray(item) ? "[]" : item !== null && typeof item === "object" ? "{}" : scalar(item)}`);
    }
    return;
  }
  for (const [k, x] of Object.entries(v as Record<string, Json>)) {
    if (x === undefined) continue;
    if (x !== null && typeof x === "object") {
      if (Array.isArray(x) ? x.length === 0 : Object.keys(x).length === 0) out.push(`${sp}${key(k)}: ${Array.isArray(x) ? "[]" : "{}"}`);
      else {
        out.push(`${sp}${key(k)}:`);
        write(x, pad + 2, out);
      }
    } else if (typeof x === "string" && blockable(x)) {
      out.push(`${sp}${key(k)}: |-`);
      for (const line of x.split("\n")) out.push(line === "" ? "" : `${sp}  ${line}`);
    } else out.push(`${sp}${key(k)}: ${scalar(x)}`);
  }
}

export function toYaml(doc: Json): string {
  const out: string[] = [];
  write(doc, 0, out);
  return `${out.join("\n")}\n`;
}
