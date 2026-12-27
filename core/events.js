// 이벤트 타입 정의 · 화이트리스트 기반 엄격 검증 · 표시 라벨
import { kstParts, parseDateTime, formatDuration } from "./time.js";

export const EVENT_TYPES = [
  "feed",
  "food",
  "sleep",
  "diaper",
  "temperature",
  "medication",
  "vaccination",
  "milestone",
  "symptom",
  "memo",
];

export const TYPE_LABELS = {
  feed: "수유",
  food: "이유식",
  sleep: "수면",
  diaper: "기저귀",
  temperature: "체온",
  medication: "약",
  vaccination: "예방접종",
  milestone: "첫 순간",
  symptom: "증상",
  memo: "메모",
};

export const TYPE_EMOJI = {
  feed: "🍼",
  food: "🥣",
  sleep: "🌙",
  diaper: "🧷",
  temperature: "🌡️",
  medication: "💊",
  vaccination: "💉",
  milestone: "⭐",
  symptom: "🤧",
  memo: "📝",
};

export const FEED_METHODS = ["formula", "breast"];
export const FEED_METHOD_LABELS = { formula: "분유", breast: "모유" };
export const DIAPER_KINDS = ["pee", "poo", "both"];
export const DIAPER_LABELS = { pee: "소변", poo: "대변", both: "소변+대변" };

/** 타입별로 허용하는 필드 화이트리스트(공통 필드 제외) */
export const TYPE_FIELDS = {
  feed: ["method", "amountMl", "durationMin"],
  food: ["amountText", "text"],
  sleep: ["endAt"],
  diaper: ["kind"],
  temperature: ["valueC"],
  medication: ["name", "text"],
  vaccination: ["name"],
  milestone: ["title", "text"],
  symptom: ["text"],
  memo: ["title", "text"],
};

export const COMMON_FIELDS = ["type", "startAt", "note"];
/** patch(수정)에서 바꿀 수 있는 공통 필드 */
export const PATCH_COMMON_FIELDS = ["startAt", "note"];

/** log_events 입력 이벤트 JSON Schema (Gemini function calling + 내부 검증 공용) */
export const EVENT_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["type", "startAt"],
  properties: {
    type: { type: "string", enum: EVENT_TYPES, description: "이벤트 종류" },
    startAt: {
      type: "string",
      description: "시작 시각 ISO 8601 +09:00 (예: 2026-12-27T02:00). 오프셋을 빼면 KST로 해석.",
    },
    endAt: { type: "string", description: "수면 종료 시각 ISO 8601 (sleep에만 필수)" },
    method: { type: "string", enum: FEED_METHODS, description: "feed: formula(분유) | breast(모유)" },
    amountMl: { type: "integer", minimum: 1, maximum: 400, description: "feed: 분유 양(ml)" },
    durationMin: { type: "integer", minimum: 1, maximum: 240, description: "feed(모유 등): 수유 시간(분)" },
    amountText: { type: "string", maxLength: 20, description: "food: 양 텍스트(예: 반 그릇)" },
    text: { type: "string", maxLength: 200, description: "food 메뉴 / medication 용량 / milestone·symptom·memo 내용" },
    kind: { type: "string", enum: DIAPER_KINDS, description: "diaper: pee(소변) | poo(대변) | both" },
    valueC: { type: "number", minimum: 34, maximum: 43, description: "temperature: 체온(℃)" },
    name: { type: "string", maxLength: 30, description: "medication 약 이름 / vaccination 백신 이름" },
    title: { type: "string", maxLength: 40, description: "milestone·memo 제목 (예: 처음 뒤집기)" },
    note: { type: "string", maxLength: 200, description: "보충 메모" },
  },
};

function cleanText(value, maxLen) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * 이벤트 1건을 검증·정규화한다.
 * @returns {{ok: true, event: object} | {ok: false, errors: {field: string, message: string}[]}}
 */
export function normalizeEvent(raw, { nowMs, index } = {}) {
  const errors = [];
  const push = (field, message) => errors.push({ field, message });
  if (!isPlainObject(raw)) {
    return { ok: false, errors: [{ field: "(event)", message: "이벤트는 객체여야 합니다." }] };
  }
  const type = raw.type;
  if (typeof type !== "string" || !EVENT_TYPES.includes(type)) {
    return {
      ok: false,
      errors: [{ field: "type", message: `type은 ${EVENT_TYPES.join("|")} 중 하나여야 합니다.` }],
    };
  }
  // 화이트리스트: 타입별 허용 필드 외의 키는 거부 (프롬프트 인젝션/오염 차단)
  const allowed = new Set([...COMMON_FIELDS, ...TYPE_FIELDS[type]]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      push(key, `${type} 이벤트에는 쓸 수 없는 필드입니다. 허용: ${[...allowed].join(", ")}`);
    }
  }

  let startMs = null;
  let startIso = null;
  if (raw.startAt == null) {
    push("startAt", "startAt은 필수입니다.");
  } else {
    const p = parseDateTime(raw.startAt, { nowMs });
    if (!p.ok) push("startAt", p.reason);
    else {
      startMs = p.ms;
      startIso = p.iso;
    }
  }

  const ev = { type, startAt: startIso ?? null };

  if (raw.note != null) {
    if (typeof raw.note !== "string") push("note", "note는 문자열이어야 합니다.");
    else {
      const t = cleanText(raw.note, 200);
      if (t) ev.note = t;
    }
  }

  const needString = (field, maxLen, required = false) => {
    const v = raw[field];
    if (v == null || v === "") {
      if (required) push(field, `${field}은(는) ${type} 이벤트에 필수입니다.`);
      return null;
    }
    if (typeof v !== "string") {
      push(field, `${field}은(는) 문자열이어야 합니다.`);
      return null;
    }
    const t = cleanText(v, maxLen + 1);
    if (!t) {
      if (required) push(field, `${field}은(는) 비어 있을 수 없습니다.`);
      return null;
    }
    if (t.length > maxLen) {
      push(field, `${field}은(는) ${maxLen}자 이하여야 합니다.`);
      return null;
    }
    return t;
  };

  switch (type) {
    case "feed": {
      const method = raw.method == null ? "formula" : raw.method;
      if (!FEED_METHODS.includes(method)) {
        push("method", "method는 formula 또는 breast 여야 합니다.");
      } else ev.method = method;
      if (raw.amountMl != null) {
        if (typeof raw.amountMl !== "number" || !Number.isFinite(raw.amountMl)) {
          push("amountMl", "amountMl은 숫자(ml)여야 합니다.");
        } else if (!Number.isInteger(raw.amountMl)) {
          push("amountMl", "amountMl은 정수(ml)여야 합니다.");
        } else if (raw.amountMl < 1 || raw.amountMl > 400) {
          push("amountMl", "amountMl은 1~400ml 범위여야 합니다(영아 1회 수유량 상한).");
        } else ev.amountMl = raw.amountMl;
      }
      if (raw.durationMin != null) {
        if (!Number.isInteger(raw.durationMin)) push("durationMin", "durationMin은 정수(분)여야 합니다.");
        else if (raw.durationMin < 1 || raw.durationMin > 240) push("durationMin", "durationMin은 1~240분 범위여야 합니다.");
        else ev.durationMin = raw.durationMin;
      }
      if (errors.length === 0 && ev.amountMl == null && ev.durationMin == null) {
        push("amountMl", "수유 기록에는 amountMl(분유 ml) 또는 durationMin(수유 시간)이 필요합니다.");
      }
      break;
    }
    case "food": {
      const amountText = needString("amountText", 20);
      const text = needString("text", 80);
      if (amountText) ev.amountText = amountText;
      if (text) ev.text = text;
      if (!amountText && !text && errors.length === 0) {
        push("amountText", "이유식 기록에는 양(amountText)이나 내용(text) 중 하나가 필요합니다.");
      }
      break;
    }
    case "sleep": {
      if (raw.endAt == null) {
        push("endAt", "수면 기록에는 endAt(끝난 시각)이 필수입니다.");
      } else {
        const p = parseDateTime(raw.endAt, { nowMs });
        if (!p.ok) push("endAt", p.reason);
        else if (startMs != null) {
          if (p.ms <= startMs) push("endAt", "endAt은 startAt보다 뒤여야 합니다.");
          else if (p.ms - startMs > 24 * 3600 * 1000) push("endAt", "수면은 24시간을 넘을 수 없습니다.");
          else {
            ev.endAt = p.iso;
            ev.durationMin = Math.round((p.ms - startMs) / 60000);
          }
        }
      }
      break;
    }
    case "diaper": {
      const kind = raw.kind == null ? "pee" : raw.kind;
      if (!DIAPER_KINDS.includes(kind)) push("kind", "kind는 pee|poo|both 중 하나여야 합니다.");
      else ev.kind = kind;
      break;
    }
    case "temperature": {
      if (raw.valueC == null) push("valueC", "체온 기록에는 valueC(℃)가 필수입니다.");
      else if (typeof raw.valueC !== "number" || !Number.isFinite(raw.valueC)) push("valueC", "valueC는 숫자여야 합니다.");
      else if (raw.valueC < 34 || raw.valueC > 43) push("valueC", "valueC는 34~43℃ 범위여야 합니다.");
      else ev.valueC = Math.round(raw.valueC * 10) / 10;
      break;
    }
    case "medication": {
      const name = needString("name", 30, true);
      const text = needString("text", 60);
      if (name) ev.name = name;
      if (text) ev.text = text;
      break;
    }
    case "vaccination": {
      const name = needString("name", 40, true);
      if (name) ev.name = name;
      break;
    }
    case "milestone": {
      const title = needString("title", 40, true);
      const text = needString("text", 200);
      if (title) ev.title = title;
      if (text) ev.text = text;
      break;
    }
    case "symptom": {
      const text = needString("text", 200, true);
      if (text) ev.text = text;
      break;
    }
    case "memo": {
      const title = needString("title", 40);
      const text = needString("text", 200, true);
      if (title) ev.title = title;
      if (text) ev.text = text;
      break;
    }
    default:
      break;
  }

  if (errors.length > 0) {
    const prefix = index == null ? "" : `events[${index}].`;
    return { ok: false, errors: errors.map((e) => ({ field: prefix + e.field, message: e.message })) };
  }
  return { ok: true, event: ev };
}

/** 수정(patch) 검증: 기존 이벤트에 patch를 합쳐 전체 이벤트로 다시 검증 */
export function applyEventPatch(existing, patch, { nowMs } = {}) {
  if (!isPlainObject(patch)) {
    return { ok: false, errors: [{ field: "patch", message: "patch는 객체여야 합니다." }] };
  }
  const type = existing.type;
  const allowed = new Set([...PATCH_COMMON_FIELDS, ...TYPE_FIELDS[type]]);
  const errors = [];
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) {
      errors.push({ field: `patch.${key}`, message: `${type} 이벤트에서 수정할 수 없는 필드입니다. 허용: ${[...allowed].join(", ")}` });
    }
  }
  if (errors.length) return { ok: false, errors };
  const merged = { type };
  for (const key of ["startAt", "note", ...TYPE_FIELDS[type]]) {
    if (key in existing && existing[key] !== undefined) merged[key] = existing[key];
  }
  if ("endAt" in existing) merged.endAt = existing.endAt;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") delete merged[k];
    else merged[k] = v;
  }
  // sleep: startAt/endAt 중 하나가 바뀌면 endAt 유지, durationMin 재계산은 normalizeEvent가 처리
  return normalizeEvent(merged, { nowMs });
}

export function eventLabel(ev) {
  switch (ev.type) {
    case "feed": {
      const method = FEED_METHOD_LABELS[ev.method] ?? "수유";
      if (ev.amountMl != null) return `${method} ${ev.amountMl}ml`;
      if (ev.durationMin != null) return `${method} ${ev.durationMin}분`;
      return method;
    }
    case "food":
      return `이유식${ev.amountText ? ` ${ev.amountText}` : ""}${ev.text ? ` (${ev.text})` : ""}`;
    case "sleep":
      return `수면 ${formatDuration(ev.durationMin)}`;
    case "diaper":
      return `기저귀(${DIAPER_LABELS[ev.kind] ?? "소변"})`;
    case "temperature":
      return `체온 ${Number(ev.valueC).toFixed(1)}℃`;
    case "medication":
      return `약 ${ev.name}${ev.text ? ` ${ev.text}` : ""}`;
    case "vaccination":
      return `예방접종 ${ev.name}`;
    case "milestone":
      return `첫 순간 · ${ev.title}`;
    case "symptom":
      return `증상 · ${ev.text}`;
    case "memo":
      return `메모${ev.title ? ` · ${ev.title}` : ""} — ${ev.text}`;
    default:
      return ev.type;
  }
}

/** 이벤트의 날짜별 표시용 요약 + 수정 폼이 쓰는 원본 필드 */
export function eventView(ev) {
  const p = kstParts(ev.startAt);
  const view = {
    id: ev.id,
    type: ev.type,
    typeLabel: TYPE_LABELS[ev.type],
    emoji: TYPE_EMOJI[ev.type],
    date: p.date,
    time: p.time,
    startAt: ev.startAt,
    endAt: ev.endAt ?? null,
    label: eventLabel(ev),
    origin: ev.origin ?? "chat",
    createdAt: ev.createdAt ?? null,
    updatedAt: ev.updatedAt ?? null,
  };
  if (ev.type === "sleep") {
    view.endTime = ev.endAt ? kstParts(ev.endAt).time : null;
    view.durationMin = ev.durationMin;
    view.endDate = ev.endAt ? kstParts(ev.endAt).date : null;
  }
  if (ev.amountMl != null) view.amountMl = ev.amountMl;
  if (ev.method != null) view.method = ev.method;
  if (ev.durationMin != null) view.durationMin = ev.durationMin;
  if (ev.valueC != null) view.valueC = ev.valueC;
  if (ev.kind != null) view.kind = ev.kind;
  if (ev.name != null) view.name = ev.name;
  if (ev.title != null) view.title = ev.title;
  if (ev.text != null) view.text = ev.text;
  if (ev.amountText != null) view.amountText = ev.amountText;
  if (ev.note != null) view.note = ev.note;
  return view;
}

/** text 필드에서 검색용 문서 문자열 만들기 (메모·첫 순간·증상 등) */
export function eventSearchDoc(ev) {
  const parts = [TYPE_LABELS[ev.type] ?? ev.type];
  if (ev.title) parts.push(ev.title);
  if (ev.name) parts.push(ev.name);
  if (ev.text) parts.push(ev.text);
  if (ev.amountText) parts.push(ev.amountText);
  if (ev.note) parts.push(ev.note);
  if (ev.type === "feed" && ev.amountMl != null) parts.push(`분유 ${ev.amountMl}ml`);
  return parts.join(" ").trim();
}
