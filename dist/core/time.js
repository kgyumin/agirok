// 시간 유틸 — 모든 기록은 Asia/Seoul(KST, 고정 UTC+09:00) 기준.
// Workers / Node 양쪽에서 동작하도록 표준 JS Date + 고정 오프셋 연산만 사용한다.

export const KST_OFFSET_MIN = 540;
export const KST_OFFSET_MS = KST_OFFSET_MIN * 60 * 1000;
export const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];
export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function toMs(value) {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

/** ISO 시각(또는 ms)을 KST 달력 좌표로 분해 */
export function kstParts(value) {
  const ms = toMs(value);
  const d = new Date(ms + KST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const ss = d.getUTCSeconds();
  const weekdayIdx = d.getUTCDay();
  return {
    ms,
    y,
    m,
    d: day,
    hh,
    mm,
    ss,
    date: `${y}-${pad2(m)}-${pad2(day)}`,
    weekdayIdx,
    weekday: WEEKDAYS_KO[weekdayIdx],
    time: `${pad2(hh)}:${pad2(mm)}`,
  };
}

export function kstDateStr(value) {
  return kstParts(value).date;
}

export function kstTimeStr(value) {
  return kstParts(value).time;
}

/** KST 달력 좌표 → "+09:00" 오프셋이 붙은 ISO 문자열 */
export function kstIsoFromParts({ y, m, d, hh = 0, mm = 0, ss = 0 }) {
  return `${y}-${pad2(m)}-${pad2(d)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}+09:00`;
}

/** ms → KST ISO 문자열(초 단위) */
export function kstIso(value) {
  const p = kstParts(value);
  return kstIsoFromParts({ y: p.y, m: p.m, d: p.d, hh: p.hh, mm: p.mm, ss: p.ss });
}

/** "YYYY-MM-DD" (KST) + n일 */
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d + n);
  const dt = new Date(utc);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function isValidDateStr(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

export function isValidTimeStr(s) {
  return typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

export function dayStartMs(dateStr) {
  return Date.parse(`${dateStr}T00:00:00+09:00`);
}

export function dayEndMs(dateStr) {
  return Date.parse(`${dateStr}T00:00:00+09:00`) + DAY_MS;
}

/** KST 하루 창 [00:00, 다음 날 00:00) */
export function dayWindow(dateStr) {
  const fromMs = dayStartMs(dateStr);
  const toMs = fromMs + DAY_MS;
  return {
    date: dateStr,
    fromMs,
    toMs,
    fromIso: kstIso(fromMs),
    toIso: kstIso(toMs),
  };
}

export function weekdayKo(dateStr) {
  return kstParts(dayStartMs(dateStr)).weekday;
}

export function formatHm(value) {
  return kstTimeStr(value);
}

export function formatMmDd(dateStr) {
  const [, m, d] = dateStr.split("-");
  return `${Number(m)}-${d}`;
}

/** "12월 27일 (일)" */
export function formatKoreanDate(dateStr, withWeekday = true) {
  const [, m, d] = dateStr.split("-").map(Number);
  const base = `${m}월 ${d}일`;
  return withWeekday ? `${base} (${weekdayKo(dateStr)})` : base;
}

export function timeStrToMinutes(t) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function minutesToTimeStr(min) {
  const total = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** 분 단위를 한국어로: 130 → "2시간 10분", 45 → "45분", 120 → "2시간" */
export function formatDuration(min) {
  if (min == null || !Number.isFinite(min)) return "-";
  const total = Math.round(Math.abs(min));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}분`;
  if (m === 0) return `${h}시간`;
  return `${h}시간 ${m}분`;
}

export function formatMl(ml) {
  if (ml == null || !Number.isFinite(ml)) return "-";
  return `${Math.round(ml).toLocaleString("en-US")}ml`;
}

const DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * 사용자/LLM 이 준 날짜-시간 문자열을 KST ISO 로 정규화한다.
 * - "2026-12-27T02:00" 처럼 오프셋이 없으면 KST(+09:00)로 해석
 * - "Z" 나 "+00:00" 이면 같은 순간의 KST 표기로 변환
 * - 범위: [now - 60일, now + 24시간] 밖이면 거부(미래/오래된 날짜 환각 차단)
 */
export function parseDateTime(value, { nowMs, maxPastDays = 60, maxFutureHours = 24 } = {}) {
  if (typeof value !== "string") {
    return { ok: false, reason: "날짜-시간은 문자열(ISO 8601)이어야 합니다." };
  }
  const s = value.trim();
  const m = DATETIME_RE.exec(s);
  if (!m) {
    return { ok: false, reason: `날짜-시간 형식을 해석할 수 없습니다: "${s.slice(0, 30)}" (예: 2026-12-27T02:00)` };
  }
  const [, y, mo, d, hh, mi, ss, zone] = m;
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mi);
  const second = ss ? Number(ss) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return { ok: false, reason: `존재하지 않는 날짜-시간입니다: "${s.slice(0, 30)}"` };
  }
  // 달력 유효성(2/30 등)
  const check = new Date(Date.UTC(Number(y), month - 1, day));
  if (check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    return { ok: false, reason: `존재하지 않는 날짜입니다: "${s.slice(0, 30)}"` };
  }
  let offsetMin = KST_OFFSET_MIN;
  if (zone) {
    if (zone === "Z") offsetMin = 0;
    else {
      const sign = zone[0] === "-" ? -1 : 1;
      const z = zone.slice(1).replace(":", "");
      offsetMin = sign * (Number(z.slice(0, 2)) * 60 + Number(z.slice(2, 4)));
    }
  }
  const ms = Date.UTC(Number(y), month - 1, day, hour, minute, second) - offsetMin * MINUTE_MS;
  if (Number.isFinite(nowMs)) {
    if (ms < nowMs - maxPastDays * DAY_MS) {
      return { ok: false, reason: `너무 오래된 날짜입니다(최근 ${maxPastDays}일까지만 기록).` };
    }
    if (ms > nowMs + maxFutureHours * 3600 * 1000) {
      return { ok: false, reason: "미래 시각은 기록할 수 없습니다." };
    }
  }
  return { ok: true, ms, iso: kstIso(ms) };
}

/** HH:mm 문자열과 KST 시각 사이의 분 차이(같은 날 기준, 자정 순환 고려) */
export function minuteDiffOfDay(timeStr, iso) {
  const a = timeStrToMinutes(timeStr);
  const b = kstParts(iso);
  const bMin = b.hh * 60 + b.mm;
  const diff = Math.abs(a - bMin);
  return Math.min(diff, 1440 - diff);
}
