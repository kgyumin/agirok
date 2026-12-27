// 의존성 없는 최소 JSON Schema 검증기 — 도구 인자 엄격 검증용.
// 지원: type(object/array/string/number/integer/boolean), properties, required,
//       additionalProperties:false, items, enum, minimum, maximum, minLength, maxLength,
//       minItems, maxItems, pattern.

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value, type) {
  const actual = typeOf(value);
  if (type === "number") return actual === "number" || actual === "integer";
  if (type === "integer") return actual === "integer";
  return actual === type;
}

/**
 * @returns {{ok: boolean, errors: {path: string, message: string}[]}}
 */
export function validateSchema(schema, value, path = "") {
  const errors = [];
  const at = (p) => p || "(root)";
  if (!schema || typeof schema !== "object") return { ok: true, errors };

  if (schema.type && !matchesType(value, schema.type)) {
    errors.push({ path: at(path), message: `${schema.type} 타입이어야 합니다.` });
    return { ok: false, errors };
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push({ path: at(path), message: `허용된 값(${schema.enum.join(" | ")}) 중 하나여야 합니다.` });
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) {
      errors.push({ path: at(path), message: `${schema.minLength}자 이상이어야 합니다.` });
    }
    if (schema.maxLength != null && value.length > schema.maxLength) {
      errors.push({ path: at(path), message: `${schema.maxLength}자 이하여야 합니다.` });
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push({ path: at(path), message: `형식(${schema.pattern})과 맞지 않습니다.` });
    }
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) errors.push({ path: at(path), message: "유한한 숫자여야 합니다." });
    if (schema.minimum != null && value < schema.minimum) {
      errors.push({ path: at(path), message: `${schema.minimum} 이상이어야 합니다.` });
    }
    if (schema.maximum != null && value > schema.maximum) {
      errors.push({ path: at(path), message: `${schema.maximum} 이하여야 합니다.` });
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) {
      errors.push({ path: at(path), message: `최소 ${schema.minItems}개가 필요합니다.` });
    }
    if (schema.maxItems != null && value.length > schema.maxItems) {
      errors.push({ path: at(path), message: `최대 ${schema.maxItems}개까지 허용됩니다.` });
    }
    if (schema.items) {
      value.forEach((item, i) => {
        const sub = validateSchema(schema.items, item, `${path}[${i}]`);
        errors.push(...sub.errors);
      });
    }
  }
  if (typeOf(value) === "object") {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (value[key] === undefined) {
          errors.push({ path: at(path ? `${path}.${key}` : key), message: "필수 항목이 없습니다." });
        }
      }
    }
    for (const key of Object.keys(value)) {
      const keyPath = path ? `${path}.${key}` : key;
      if (!(key in props)) {
        if (schema.additionalProperties === false) {
          errors.push({ path: keyPath, message: "허용되지 않은 필드입니다." });
        }
        continue;
      }
      if (value[key] !== undefined) {
        const sub = validateSchema(props[key], value[key], keyPath);
        errors.push(...sub.errors);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Gemini function calling 용 OpenAPI 스키마로 변환 (대문자 타입, additionalProperties 제거) */
export function toGeminiSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties" || k === "$schema") continue;
    if (k === "type" && typeof v === "string") {
      out.type = v.toUpperCase();
    } else if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    } else if (k === "items") {
      out.items = toGeminiSchema(v);
    } else if (k === "required" && Array.isArray(v) && v.length === 0) {
      // Gemini는 빈 required 배열을 거부할 수 있어 생략
    } else {
      out[k] = v;
    }
  }
  return out;
}
