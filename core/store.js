// 가족 저장소 — 런타임 공용(MemoryStore · Cloudflare KV). 로컬 파일 저장소는 src/server/json-store.js.
import { buildDemoEvents, DEMO_CODE, DEMO_PROFILE } from "./seed.js";
import { kstDateStr, kstIso, dayWindow } from "./time.js";

export function newId(prefix = "evt") {
  const uuid = globalThis.crypto?.randomUUID?.();
  const raw = uuid ? uuid.replace(/-/g, "") : `${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  return `${prefix}_${raw.slice(0, 10)}`;
}

export class MemoryStore {
  constructor(initialFamilies = null) {
    this.families = new Map();
    if (initialFamilies) {
      for (const [code, fam] of Object.entries(initialFamilies)) this.families.set(code, structuredClone(fam));
    }
  }

  async getFamily(code) {
    const fam = this.families.get(code);
    return fam ? structuredClone(fam) : null;
  }

  async putFamily(code, family) {
    this.families.set(code, structuredClone(family));
  }
}

/** Cloudflare Workers KV 어댑터: 가족 코드 1개 = KV 키 1개(JSON) */
export class KvStore {
  constructor(kv, prefix = "agirok:family:") {
    this.kv = kv;
    this.prefix = prefix;
  }

  async getFamily(code) {
    const raw = await this.kv.get(this.prefix + code);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async putFamily(code, family) {
    await this.kv.put(this.prefix + code, JSON.stringify(family));
  }
}

export function createFamilyRecord(code, { nickname = "우리 아기", ageMonths = null, isDemo = false } = {}, nowMs) {
  const nowIso = kstIso(nowMs);
  return {
    code,
    isDemo,
    createdAt: nowIso,
    updatedAt: nowIso,
    demoSeedDate: null,
    profile: { nickname, ageMonths, createdAt: nowIso },
    events: [],
  };
}

const byStart = (a, b) => Date.parse(a.startAt) - Date.parse(b.startAt);

export function sortEvents(events) {
  return events.slice().sort(byStart);
}

export function eventsInRange(events, { fromMs, toMs }) {
  return sortEvents(
    events.filter((e) => {
      const ms = Date.parse(e.startAt);
      return ms >= fromMs && ms < toMs;
    }),
  );
}

/**
 * 체험용 데모 가족(코드 0000, 하늘이 · 11개월).
 * - 처음 열면 최근 14일 데이터를 만든다.
 * - 날짜가 바뀌면 시드 기록만 오늘 기준으로 다시 만든다(사용자가 추가한 기록은 유지).
 */
export async function ensureDemoFamily(store, nowMs) {
  const today = kstDateStr(nowMs);
  let fam = await store.getFamily(DEMO_CODE);
  if (!fam) {
    fam = createFamilyRecord(DEMO_CODE, { ...DEMO_PROFILE, isDemo: true }, nowMs);
    fam.events = buildDemoEvents(nowMs);
    fam.demoSeedDate = today;
    await store.putFamily(DEMO_CODE, fam);
    return fam;
  }
  if (fam.demoSeedDate !== today) {
    const userEvents = fam.events.filter((e) => e.origin !== "seed");
    fam.events = sortEvents([...buildDemoEvents(nowMs), ...userEvents]);
    fam.demoSeedDate = today;
    fam.updatedAt = kstIso(nowMs);
    await store.putFamily(DEMO_CODE, fam);
  }
  return fam;
}

/** 모든 가족 공통: 접근 시 데모 가족이면 시드 최신화 */
export async function loadFamily(store, code, nowMs) {
  if (code === DEMO_CODE) return ensureDemoFamily(store, nowMs);
  return store.getFamily(code);
}

export async function addFamilyEvents(store, code, events, nowMs, origin = "chat") {
  const fam = await store.getFamily(code);
  if (!fam) return null;
  const nowIso = kstIso(nowMs);
  const added = events.map((e) => ({
    ...e,
    id: e.id ?? newId("evt"),
    origin,
    createdAt: nowIso,
    updatedAt: nowIso,
  }));
  fam.events = sortEvents([...fam.events, ...added]);
  fam.updatedAt = nowIso;
  await store.putFamily(code, fam);
  return added;
}

export async function updateFamilyEvent(store, code, eventId, patch, nowMs) {
  const fam = await store.getFamily(code);
  if (!fam) return null;
  const idx = fam.events.findIndex((e) => e.id === eventId);
  if (idx < 0) return null;
  const before = fam.events[idx];
  const after = { ...before, ...patch, id: before.id, type: before.type, origin: before.origin ?? "chat", createdAt: before.createdAt, updatedAt: kstIso(nowMs) };
  if (patch.durationMin === undefined && after.type === "sleep" && after.endAt && after.startAt) {
    after.durationMin = Math.round((Date.parse(after.endAt) - Date.parse(after.startAt)) / 60000);
  }
  fam.events[idx] = after;
  fam.events = sortEvents(fam.events);
  fam.updatedAt = kstIso(nowMs);
  await store.putFamily(code, fam);
  return { before, after };
}

export async function deleteFamilyEvent(store, code, eventId, nowMs) {
  const fam = await store.getFamily(code);
  if (!fam) return null;
  const idx = fam.events.findIndex((e) => e.id === eventId);
  if (idx < 0) return null;
  const [removed] = fam.events.splice(idx, 1);
  fam.updatedAt = kstIso(nowMs);
  await store.putFamily(code, fam);
  return removed;
}

/** 기간(날짜 배열)의 이벤트 */
export function eventsOnDate(events, date) {
  const win = dayWindow(date);
  return eventsInRange(events, win);
}
