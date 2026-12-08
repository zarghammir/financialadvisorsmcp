// The JSON Schema subset the schema pack uses, checked here against the model's answer: the
// same schema is sent as the answer format, so the two never drift apart. Errors name the path
// only, never the value, so they can be logged.

export type JsonType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

export type JsonSchema = {
  type: JsonType | JsonType[];
  description?: string;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: false;
  items?: JsonSchema;
  enum?: readonly string[];
};

const typeOf = (value: unknown): JsonType | undefined => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isFinite(value) ? 'number' : undefined;
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'object') {
    return typeof value as JsonType;
  }
  return undefined;
};

const fits = (value: unknown, type: JsonType): boolean => {
  const actual = typeOf(value);
  if (type === 'integer') return actual === 'number' && Number.isInteger(value);
  return actual === type;
};

const MAX_ERRORS = 20;

export const validateJson = (value: unknown, schema: JsonSchema, path = '$', errors: string[] = []): string[] => {
  if (errors.length >= MAX_ERRORS) return errors;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (!types.some((type) => fits(value, type))) {
    errors.push(`${path}: not ${types.join(' or ')}`);
    return errors;
  }
  if (schema.enum !== undefined && !schema.enum.includes(value as string)) {
    errors.push(`${path}: not an allowed value`);
    return errors;
  }
  if (typeOf(value) === 'object' && schema.properties !== undefined) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) errors.push(`${path}.${key}: missing`);
    }
    for (const [key, item] of Object.entries(record)) {
      const property = Object.prototype.hasOwnProperty.call(schema.properties, key) ? schema.properties[key] : undefined;
      // the key itself could be anything the model wrote, so it is never echoed
      if (property === undefined) {
        if (schema.additionalProperties === false) errors.push(`${path}: an unexpected key`);
        continue;
      }
      validateJson(item, property, `${path}.${key}`, errors);
    }
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, index) => validateJson(item, schema.items as JsonSchema, `${path}[${index}]`, errors));
  }
  return errors;
};
