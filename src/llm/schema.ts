/**
 * A small JSON Schema subset validator (no dependency). Every LLM answer passes through here
 * before anything else touches it. Supported keywords: type, properties, required,
 * additionalProperties:false, enum, items, minItems, maxItems, minLength, maxLength, pattern.
 * The same schema objects are shown to the model in the prompt.
 */
export interface Schema {
  type: "object" | "array" | "string" | "number" | "integer" | "boolean";
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  enum?: readonly (string | number)[];
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  description?: string;
}

export function validate(value: unknown, schema: Schema, path = "$", errors: string[] = []): string[] {
  if (errors.length >= 20) return errors;
  const err = (m: string) => errors.push(`${path}: ${m}`);
  switch (schema.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return err("must be an object"), errors;
      const o = value as Record<string, unknown>;
      for (const k of schema.required ?? []) if (!(k in o)) err(`missing "${k}"`);
      for (const [k, v] of Object.entries(o)) {
        const sub = schema.properties?.[k];
        if (sub) validate(v, sub, `${path}.${k}`, errors);
        else if (schema.additionalProperties === false) err(`unexpected "${k}"`);
      }
      break;
    }
    case "array": {
      if (!Array.isArray(value)) return err("must be an array"), errors;
      if (schema.minItems !== undefined && value.length < schema.minItems) err(`needs at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) err(`at most ${schema.maxItems} items`);
      if (schema.items) value.forEach((v, i) => validate(v, schema.items!, `${path}[${i}]`, errors));
      break;
    }
    case "string": {
      if (typeof value !== "string") return err("must be a string"), errors;
      if (schema.minLength !== undefined && value.length < schema.minLength) err(`shorter than ${schema.minLength}`);
      if (schema.maxLength !== undefined && value.length > schema.maxLength) err(`longer than ${schema.maxLength}`);
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) err("has a wrong format");
      break;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return err("must be a number"), errors;
      if (schema.type === "integer" && !Number.isInteger(value)) err("must be an integer");
      break;
    }
    case "boolean":
      if (typeof value !== "boolean") err("must be a boolean");
      break;
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) err(`must be one of ${schema.enum.join(", ")}`);
  return errors;
}
