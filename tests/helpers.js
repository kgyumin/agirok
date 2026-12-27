// 테스트 공용 헬퍼 (node --test)
import { MemoryStore, ensureDemoFamily, loadFamily } from "../src/core/store.js";

export const NOW = Date.parse("2026-12-27T20:47:00+09:00");
export const DEMO = "0000";

export async function setupDemo(nowMs = NOW) {
  const store = new MemoryStore();
  const fam = await ensureDemoFamily(store, nowMs);
  const ctx = {
    store,
    code: DEMO,
    nowMs,
    embedder: null,
    loadFamily: () => loadFamily(store, DEMO, nowMs),
  };
  return { store, fam, ctx };
}

export function findTodayFeed(fam, time) {
  return fam.events.find((e) => e.type === "feed" && String(e.startAt).includes(`T${time}`) && String(e.startAt).startsWith("2026-12-27"));
}
