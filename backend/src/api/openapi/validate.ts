// A small JSON Schema reader for the description's own schemas, so the example checker can hold a live answer to the schema the description gives its route.
// It understands exactly what the description uses: $ref into components, type (one or a list), enum, const, pattern, minimum, maximum, properties, required, additionalProperties, items, oneOf, anyOf, allOf.
// `format` is not checked. A field the schema does not list is allowed (the description says to ignore it) unless additionalProperties says otherwise.
import type { Json } from "./spec.js";

type Obj = { [k: string]: Json };

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

const isType = (v: unknown, t: string): boolean => (t === "number" ? typeof v === "number" : typeOf(v) === t);

/** What is wrong with `value` against `schema`, one line each with the place; empty when it fits. */
export function validate(schema: Json, value: unknown, root: Obj, at = "$"): string[] {
  if (schema === true || schema === undefined) return [];
  if (!isObj(schema)) return [`${at}: the schema is not an object`];
  if (typeof schema["$ref"] === "string") {
    let node: unknown = root;
    for (const part of schema["$ref"].replace(/^#\//, "").split("/")) node = (node as Record<string, unknown> | undefined)?.[part];
    if (node === undefined) return [`${at}: ${schema["$ref"]} does not resolve`];
    return validate(node as Json, value, root, at);
  }
  const errors: string[] = [];
  if (schema["type"] !== undefined) {
    const types = ([] as Json[]).concat(schema["type"]) as string[];
    if (!types.some((t) => isType(value, t))) return [`${at}: is ${typeOf(value)}, the schema wants ${types.join(" or ")}`];
  }
  if (schema["const"] !== undefined && value !== schema["const"]) errors.push(`${at}: is not ${JSON.stringify(schema["const"])}`);
  if (Array.isArray(schema["enum"]) && !schema["enum"].includes(value as Json)) errors.push(`${at}: ${JSON.stringify(value)} is not one of ${(schema["enum"] as Json[]).join(", ")}`);
  if (typeof value === "string" && typeof schema["pattern"] === "string" && !new RegExp(schema["pattern"]).test(value)) errors.push(`${at}: ${JSON.stringify(value.slice(0, 40))} does not match ${schema["pattern"]}`);
  if (typeof value === "number") {
    if (typeof schema["minimum"] === "number" && value < schema["minimum"]) errors.push(`${at}: ${value} is below ${schema["minimum"]}`);
    if (typeof schema["maximum"] === "number" && value > schema["maximum"]) errors.push(`${at}: ${value} is above ${schema["maximum"]}`);
  }
  if (isObj(value)) {
    for (const k of (schema["required"] as string[] | undefined) ?? []) if (!(k in value)) errors.push(`${at}: lacks ${k}`);
    const props = isObj(schema["properties"]) ? schema["properties"] : {};
    for (const [k, v] of Object.entries(value)) {
      if (k in props) errors.push(...validate(props[k]!, v, root, `${at}.${k}`));
      else if (isObj(schema["additionalProperties"])) errors.push(...validate(schema["additionalProperties"], v, root, `${at}.${k}`));
      else if (schema["additionalProperties"] === false) errors.push(`${at}: has ${k}, which the schema does not allow`);
    }
  }
  if (Array.isArray(value) && schema["items"] !== undefined) value.forEach((v, i) => errors.push(...validate(schema["items"]!, v, root, `${at}[${i}]`)));
  if (Array.isArray(schema["allOf"])) for (const s of schema["allOf"]) errors.push(...validate(s, value, root, at));
  if (Array.isArray(schema["oneOf"])) {
    const fits = schema["oneOf"].filter((s) => validate(s, value, root, at).length === 0).length;
    if (fits !== 1) errors.push(`${at}: fits ${fits} of the oneOf choices, not exactly one`);
  }
  if (Array.isArray(schema["anyOf"]) && !schema["anyOf"].some((s) => validate(s, value, root, at).length === 0)) errors.push(`${at}: fits none of the anyOf choices`);
  return errors;
}
