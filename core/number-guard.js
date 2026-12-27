// 숫자 가드 — LLM 최종 답변에 '도구 반환값·컨텍스트'에 없는 숫자가 있으면 감지·교정한다.

const NUM_RE = /\d+(?:[.,]\d+)*/g;

function normValue(v) {
  return Math.round(Math.abs(v) * 1e6) / 1e6;
}

/** 문자열에서 숫자 토큰 추출: [{token, value}] */
export function extractNumbers(text) {
  const out = [];
  const s = String(text ?? "");
  let m;
  NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(s)) !== null) {
    const token = m[0];
    const value = Number(token.replace(/,/g, ""));
    if (Number.isFinite(value)) out.push({ token, value: normValue(value) });
  }
  return out;
}

/** 도구 결과/컨텍스트 객체에서 허용 숫자 집합을 만든다 (임베딩 벡터는 제외) */
export function collectNumbers(value, set = new Set(), depth = 0) {
  if (depth > 12 || value == null) return set;
  if (typeof value === "number") {
    if (Number.isFinite(value)) set.add(normValue(value));
    return set;
  }
  if (typeof value === "string") {
    for (const n of extractNumbers(value)) set.add(n.value);
    return set;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, set, depth + 1);
    return set;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "embedding" || k === "newEmbeddings") continue;
      collectNumbers(v, set, depth + 1);
    }
  }
  return set;
}

/**
 * 답변 텍스트의 숫자가 모두 허용 집합에 있는지 검사.
 * @returns {{ok: boolean, violations: {token: string, value: number}[], checked: number}}
 */
export function checkNumbers(text, allowed) {
  const nums = extractNumbers(text);
  const violations = [];
  const seen = new Set();
  for (const n of nums) {
    if (allowed.has(n.value)) continue;
    if (seen.has(n.token)) continue;
    seen.add(n.token);
    violations.push(n);
  }
  return { ok: violations.length === 0, violations, checked: nums.length };
}

/** 재생성도 실패했을 때: 위반 숫자 토큰을 가리고 안내 문구를 덧붙인다 */
export function sanitizeNumbers(text, violations) {
  let out = String(text ?? "");
  for (const v of violations) {
    const escaped = v.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "g"), "□");
  }
  return `${out}\n※ 도구 결과에서 확인되지 않은 수치는 표시하지 않았어요.`;
}
