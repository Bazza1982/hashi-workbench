function invalid(field, reason) {
  const error = new Error('INVALID_PARAMS');
  error.rpcMessage = 'INVALID_PARAMS';
  error.rpcData = { field, reason };
  throw error;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validate(value, schema, field) {
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.anyOf)) {
    const accepted = schema.anyOf.some((candidate) => {
      try {
        validate(value, candidate, field);
        return true;
      } catch {
        return false;
      }
    });
    if (!accepted) invalid(field, `${field} does not match an accepted shape`);
    return;
  }
  if (Object.hasOwn(schema, 'const') && !sameValue(value, schema.const)) {
    invalid(field, `${field} must match the declared constant`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => sameValue(value, item))) {
    invalid(field, `${field} is not an allowed value`);
  }
  if (schema.type === 'object') {
    if (!isObject(value)) invalid(field, `${field} must be an object`);
    const properties = isObject(schema.properties) ? schema.properties : {};
    for (const required of schema.required || []) {
      if (!Object.hasOwn(value, required)) {
        invalid(`${field}.${required}`, `${field}.${required} is required`);
      }
    }
    if (schema.additionalProperties === false) {
      const unknown = Object.keys(value).find((key) => !Object.hasOwn(properties, key));
      if (unknown) {
        invalid(`${field}.${unknown}`, `${field}.${unknown} is unsupported`);
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) validate(child, properties[key], `${field}.${key}`);
    }
    return;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) invalid(field, `${field} must be an array`);
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      invalid(field, `${field} contains too few items`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      invalid(field, `${field} contains too many items`);
    }
    value.forEach((item, index) => validate(item, schema.items, `${field}[${index}]`));
    return;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') invalid(field, `${field} must be a string`);
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      invalid(field, `${field} is too short`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      invalid(field, `${field} is too long`);
    }
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) {
      invalid(field, `${field} has an invalid format`);
    }
    return;
  }
  if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value)) invalid(field, `${field} must be an integer`);
  } else if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalid(field, `${field} must be a finite number`);
    }
  } else if (schema.type === 'boolean' && typeof value !== 'boolean') {
    invalid(field, `${field} must be a boolean`);
  }
  if (['integer', 'number'].includes(schema.type)) {
    if (schema.minimum !== undefined && value < schema.minimum) {
      invalid(field, `${field} is below the minimum`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      invalid(field, `${field} exceeds the maximum`);
    }
  }
}

export function validateMinatoToolInput(value, schema) {
  validate(value, schema, 'arguments');
  return value;
}
