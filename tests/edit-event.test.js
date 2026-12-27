import test from "node:test";
import assert from "node:assert/strict";
import { setupDemo, findTodayFeed } from "./helpers.js";
import { executeTool } from "../src/core/tools.js";

test("edit_event: eventId 로 수정 → 저장소·요약에 반영", async () => {
  const { store, fam, ctx } = await setupDemo();
  const target = findTodayFeed(fam, "04:00");
  assert.equal(target.amountMl, 90);
  const res = await executeTool("edit_event", { action: "update", eventId: target.id, patch: { amountMl: 100 } }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.badge, "기록 1건 수정");
  assert.equal(res.result.after.label, "분유 100ml");
  assert.equal(res.result.before.label, "분유 90ml");
  assert.deepEqual(res.result.changes, [{ field: "amountMl", from: 90, to: 100 }]);
  const updated = (await store.getFamily("0000")).events.find((e) => e.id === target.id);
  assert.equal(updated.amountMl, 100);
  const sum = await executeTool("get_summary", { period: "day", compare: "none" }, ctx);
  assert.equal(sum.result.feed.totalMl, 440);
});

test("edit_event: lookup(type·date·time) 으로 수정", async () => {
  const { store, ctx } = await setupDemo();
  const res = await executeTool("edit_event", { action: "update", lookup: { type: "feed", date: "2026-12-27", time: "04:00" }, patch: { amountMl: 105 } }, ctx);
  assert.equal(res.ok, true);
  const ev = (await store.getFamily("0000")).events.find((e) => e.type === "feed" && String(e.startAt).includes("T04:00"));
  assert.equal(ev.amountMl, 105);
});

test("edit_event: withinMinutes 허용 오차", async () => {
  const { ctx } = await setupDemo();
  const res = await executeTool("edit_event", { action: "update", lookup: { type: "feed", date: "2026-12-27", time: "04:10", withinMinutes: 15 }, patch: { amountMl: 95 } }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.result.before.time, "04:00");
});

test("edit_event: 여러 건이면 AMBIGUOUS_MATCH 와 후보 목록(변경 없음)", async () => {
  const { store, ctx } = await setupDemo();
  const before = (await store.getFamily("0000")).events.find((e) => e.type === "feed" && String(e.startAt).includes("T04:00")).amountMl;
  const res = await executeTool("edit_event", { action: "update", lookup: { type: "feed", date: "2026-12-27" }, patch: { amountMl: 150 } }, ctx);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "AMBIGUOUS_MATCH");
  assert.equal(res.error.candidates.length, 4);
  assert.ok(res.error.candidates.every((c) => c.eventId && c.time && c.label));
  const after = (await store.getFamily("0000")).events.find((e) => e.type === "feed" && String(e.startAt).includes("T04:00")).amountMl;
  assert.equal(after, before);
});

test("edit_event: lookup.latest=true 면 가장 최근 1건", async () => {
  const { ctx } = await setupDemo();
  const res = await executeTool("edit_event", { action: "delete", lookup: { type: "temperature", date: "2026-12-27", latest: true } }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.result.deleted.time, "09:00");
  const sum = await executeTool("get_summary", { period: "day", compare: "none" }, ctx);
  assert.equal(sum.result.temperature.count, 0);
});

test("edit_event: 삭제(by eventId), 없는 id → NOT_FOUND", async () => {
  const { store, fam, ctx } = await setupDemo();
  const target = findTodayFeed(fam, "02:00");
  const del = await executeTool("edit_event", { action: "delete", eventId: target.id }, ctx);
  assert.equal(del.ok, true);
  assert.equal(del.badge, "기록 1건 삭제");
  assert.equal(del.result.deleted.label, "분유 120ml");
  assert.equal((await store.getFamily("0000")).events.some((e) => e.id === target.id), false);
  const missing = await executeTool("edit_event", { action: "delete", eventId: "evt_does_not_exist" }, ctx);
  assert.equal(missing.error.code, "NOT_FOUND");
});

test("edit_event: 규칙 위반 patch 거부·원본 유지", async () => {
  const { store, fam, ctx } = await setupDemo();
  const target = findTodayFeed(fam, "04:00");
  const bad = await executeTool("edit_event", { action: "update", eventId: target.id, patch: { amountMl: 900 } }, ctx);
  assert.equal(bad.ok, false);
  assert.ok(["INVALID_ARGS", "INVALID_PATCH"].includes(bad.error.code));
  const unchanged = (await store.getFamily("0000")).events.find((e) => e.id === target.id);
  assert.equal(unchanged.amountMl, 90);
  // 스키마 범위 안이지만 타입 규칙을 어기는 patch → INVALID_PATCH
  const nap = fam.events.find((e) => e.type === "sleep" && String(e.startAt).includes("T09:30") && String(e.startAt).startsWith("2026-12-27"));
  const badSleep = await executeTool("edit_event", { action: "update", eventId: nap.id, patch: { endAt: "2026-12-27T09:00" } }, ctx);
  assert.equal(badSleep.ok, false);
  assert.equal(badSleep.error.code, "INVALID_PATCH");
  assert.ok(badSleep.error.details.some((d) => d.field === "endAt"));
  assert.equal((await store.getFamily("0000")).events.find((e) => e.id === nap.id).durationMin, 80);
  const schemaBad = await executeTool("edit_event", { action: "update", eventId: target.id, patch: { evil: 1 } }, ctx);
  assert.equal(schemaBad.error.code, "INVALID_ARGS");
  const noPatch = await executeTool("edit_event", { action: "update", eventId: target.id }, ctx);
  assert.equal(noPatch.error.code, "INVALID_ARGS");
  const noTarget = await executeTool("edit_event", { action: "delete" }, ctx);
  assert.equal(noTarget.error.code, "INVALID_ARGS");
});

test("edit_event: 수면 endAt 수정 시 durationMin 재계산", async () => {
  const { store, fam, ctx } = await setupDemo();
  const nap = fam.events.find((e) => e.type === "sleep" && String(e.startAt).includes("T09:30") && String(e.startAt).startsWith("2026-12-27"));
  assert.equal(nap.durationMin, 80);
  const res = await executeTool("edit_event", { action: "update", eventId: nap.id, patch: { endAt: "2026-12-27T11:30" } }, ctx);
  assert.equal(res.ok, true);
  const after = (await store.getFamily("0000")).events.find((e) => e.id === nap.id);
  assert.equal(after.durationMin, 120);
  assert.equal(after.endAt, "2026-12-27T11:30:00+09:00");
});

test("edit_event: 시각 이동(startAt)도 가능", async () => {
  const { fam, ctx } = await setupDemo();
  const target = findTodayFeed(fam, "04:00");
  const res = await executeTool("edit_event", { action: "update", eventId: target.id, patch: { startAt: "2026-12-27T05:00" } }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.result.after.time, "05:00");
});
