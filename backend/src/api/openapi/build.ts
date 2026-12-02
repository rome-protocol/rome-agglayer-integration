// Small builders for the description, so a route reads as what it is: its parameters, its body, its answers.
import type { Json } from "./spec.js";

type Obj = { [k: string]: Json };

export const ref = (kind: "schemas" | "responses" | "parameters", name: string): Obj => ({ $ref: `#/components/${kind}/${name}` });

/** A query, path or header parameter. `schema` is a type name or a schema. */
export function param(name: string, where: "query" | "path", schema: string | Obj, description: string, required = where === "path"): Obj {
  return { name, in: where, required, description, schema: typeof schema === "string" ? { type: schema } : schema };
}

/** The answers of an error status: a reference to the status's shared answer. */
export const fail = (...statuses: number[]): Obj => Object.fromEntries(statuses.map((s) => [String(s), ref("responses", `Error${s}`)]));

export const json = (schema: Obj): Obj => ({ "application/json": { schema } });

/** A 200 (or other success) answer with its schema. */
export const ok = (description: string, schema: Obj, status = "200"): Obj => ({ [status]: { description, content: json(schema) } });

export interface Op {
  id: string;
  tag: string;
  summary: string;
  description: string;
  parameters?: Obj[];
  body?: { schema: Obj; description?: string };
  responses: Obj;
  /** The switch of /v1/switches that decides whether the route answers; absent: always on. */
  switch?: string;
}

/** One operation. The switch, when there is one, is said in the description and as an extension. */
export function op(o: Op): Obj {
  return {
    operationId: o.id,
    tags: [o.tag],
    summary: o.summary,
    description: o.switch ? `${o.description}\n\nAnswers only while the \`${o.switch}\` switch of \`GET /v1/switches\` is on; with it off the route answers 404.` : o.description,
    ...(o.parameters && { parameters: o.parameters }),
    ...(o.body && { requestBody: { required: true, ...(o.body.description && { description: o.body.description }), content: json(o.body.schema) } }),
    responses: o.responses,
    ...(o.switch && { "x-switch": o.switch }),
  };
}

export const str = (description?: string, extra: Obj = {}): Obj => ({ type: "string", ...(description && { description }), ...extra });
export const int = (description?: string, extra: Obj = {}): Obj => ({ type: "integer", ...(description && { description }), ...extra });
export const bool = (description?: string): Obj => ({ type: "boolean", ...(description && { description }) });
export const nullable = (schema: Obj): Obj => ({ oneOf: [schema, { type: "null" }] });
export const arr = (items: Obj, description?: string): Obj => ({ type: "array", items, ...(description && { description }) });
export const obj = (properties: Obj, required: string[] = [], description?: string): Obj => ({ type: "object", ...(description && { description }), ...(required.length > 0 && { required }), properties });
export const enumOf = (values: readonly string[], description?: string): Obj => ({ type: "string", enum: [...values], ...(description && { description }) });
