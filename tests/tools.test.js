import test from "node:test";
import assert from "node:assert/strict";
import { setupDemo, NOW } from "./helpers.js";
import { TOOL_DEFINITIONS, TOOL_SCHEMAS, TOOL_NAMES } from "../src/core/tool-schemas.js";
import { validateSchema, toGeminiSchema } from "../src/core/validate.js";
import { executeTool } from "../src/core/tools.js";
import { normalizeEvent, applyEventPatch } from "../src/core/events.js";

test("도구는 정확히 5종", () => {
  assert.deepEqual(TOOL_NAMES.sort(), ["build_doctor_note", "edit_event", "get_summary", "log_events", "search_memories"]);
  assert.equal(TOOL_DEFINITIONS.length, 5);
  for (const d of TOOL_DEFINITIONS) {
    assert.ok(d.description.length > 20, `${d.name} 설명`);
    const gem = toGeminiSchema(d.schema);
    assert.equal(gem.additionalProperties, undefined);
    assert.equal(gem.type, "OBJECT");
  }
});

test("스키마 검증: log_events 화이트리스트·범위·필수값", () => {
  const s = TOOL_SCHEMAS.log_events;
  const okArgs = { events: [{ type: "feed", startAt: "2026-12-27T02:00", amountMl: 120, method: "formula" }] };
  assert.equal(validateSchema(s, okArgs).ok, true);
  // 알 수 없는 필드
  assert.equal(validateSchema(s, { events: [{ type: "feed", startAt: "2026-12-27T02:00", amountMl: 120, hack: "x" }] }).ok, false);
  // 범위 초과(900ml 환각)
  assert.equal(validateSchema(s, { events: [{ type: "feed", startAt: "2026-12-27T02:00", amountMl: 900 }] }).ok, false);
  // 잘못된 enum
  assert.equal(validateSchema(s, { events: [{ type: "cry", startAt: "2026-12-27T02:00" }] }).ok, false);
  // 빈 배열
  assert.equal(validateSchema(s, { events: [] }).ok, false);
  // events 아님
  assert.equal(validateSchema(s, null).ok, false);
});

test("normalizeEvent: 타입별 규칙", () => {
  const ref = { nowMs: NOW };
  // feed: 분유인데 양/시간 없음
  assert.equal(normalizeEvent({ type: "feed", startAt: "2026-12-27T02:00" }, ref).ok, false);
  // feed: 정상 + 기본 method formula
  const f = normalizeEvent({ type: "feed", startAt: "2026-12-27T02:00", amountMl: 120 }, ref);
  assert.equal(f.ok, true);
  assert.equal(f.event.method, "formula");
  // 소수 ml 거부
  assert.equal(normalizeEvent({ type: "feed", startAt: "2026-12-27T02:00", amountMl: 120.5 }, ref).ok, false);
  // sleep: endAt 필수, 순서 검증, duration 계산
  assert.equal(normalizeEvent({ type: "sleep", startAt: "2026-12-27T09:30" }, ref).ok, false);
  assert.equal(normalizeEvent({ type: "sleep", startAt: "2026-12-27T09:30", endAt: "2026-12-27T09:00" }, ref).ok, false);
  const sl = normalizeEvent({ type: "sleep", startAt: "2026-12-27T09:30", endAt: "2026-12-27T10:50" }, ref);
  assert.equal(sl.ok, true);
  assert.equal(sl.event.durationMin, 80);
  // temperature 범위
  assert.equal(normalizeEvent({ type: "temperature", startAt: "2026-12-27T09:00", valueC: 30 }, ref).ok, false);
  assert.equal(normalizeEvent({ type: "temperature", startAt: "2026-12-27T09:00", valueC: 36.84 }, ref).event.valueC, 36.8);
  // diaper 기본값 pee
  assert.equal(normalizeEvent({ type: "diaper", startAt: "2026-12-27T07:00" }, ref).event.kind, "pee");
  // milestone title 필수
  assert.equal(normalizeEvent({ type: "milestone", startAt: "2026-12-27T10:00" }, ref).ok, false);
  // sleep 에 amountMl 같은 다른 타입 필드
  assert.equal(normalizeEvent({ type: "sleep", startAt: "2026-12-27T09:30", endAt: "2026-12-27T10:00", amountMl: 10 }, ref).ok, false);
  // 제어문자 정리
  assert.equal(normalizeEvent({ type: "memo", startAt: "2026-12-27T09:00", text: "  hi\u0000 there  " }, ref).event.text, "hi there");
  // 미래 시각 거부
  assert.equal(normalizeEvent({ type: "memo", startAt: "2026-12-30T09:00", text: "x" }, ref).ok, false);
});

test("applyEventPatch: 필드 화이트리스트와 재검증", () => {
  const feed = { type: "feed", method: "formula", amountMl: 90, startAt: "2026-12-27T04:00:00+09:00" };
  assert.equal(applyEventPatch(feed, { amountMl: 100 }, { nowMs: NOW }).event.amountMl, 100);
  assert.equal(applyEventPatch(feed, { type: "sleep" }, { nowMs: NOW }).ok, false);
  assert.equal(applyEventPatch(feed, { amountMl: 900 }, { nowMs: NOW }).ok, false);
  const sl = { type: "sleep", startAt: "2026-12-27T09:30:00+09:00", endAt: "2026-12-27T10:50:00+09:00", durationMin: 80 };
  const p = applyEventPatch(sl, { endAt: "2026-12-27T11:30:00+09:00" }, { nowMs: NOW });
  assert.equal(p.ok, true);
  assert.equal(p.event.durationMin, 120);
});

test("log_events: 다중 이벤트 저장 + 결과에 필드 포함", async () => {
  const { store, ctx } = await setupDemo();
  const before = (await store.getFamily("0000")).events.length;
  const res = await executeTool(
    "log_events",
    {
      events: [
        { type: "feed", startAt: "2026-12-27T02:00", amountMl: 120 },
        { type: "feed", startAt: "2026-12-27T04:00", amountMl: 90 },
        { type: "diaper", startAt: "2026-12-27T07:00", kind: "pee" },
        { type: "food", startAt: "2026-12-27T09:00", amountText: "반 그릇" },
        { type: "sleep", startAt: "2026-12-27T15:30", endAt: "2026-12-27T16:10" },
      ],
    },
    ctx,
  );
  assert.equal(res.ok, true);
  assert.equal(res.badge, "기록 5건 저장");
  assert.equal(res.result.saved.length, 5);
  assert.equal(res.result.saved[0].amountMl, 120);
  assert.equal(res.result.saved[3].amountText, "반 그릇");
  assert.equal(res.result.saved[4].durationMin, 40);
  const after = await store.getFamily("0000");
  assert.equal(after.events.length, before + 5);
});

test("log_events: 하나라도 규칙에 어긋나면 통째로 거부(원자적)", async () => {
  const { store, ctx } = await setupDemo();
  const before = (await store.getFamily("0000")).events.length;
  const res = await executeTool(
    "log_events",
    {
      events: [
        { type: "feed", startAt: "2026-12-27T02:00", amountMl: 120 },
        { type: "sleep", startAt: "2026-12-27T04:00" }, // endAt 누락 → 규칙 위반
      ],
    },
    ctx,
  );
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "INVALID_EVENTS");
  assert.ok(res.error.details.some((d) => d.field === "events[1].endAt"));
  assert.equal((await store.getFamily("0000")).events.length, before);
});

test("executeTool: 알 수 없는 도구·잘못된 인자·미래 날짜", async () => {
  const { ctx } = await setupDemo();
  const unknown = await executeTool("drop_database", {}, ctx);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "UNKNOWN_TOOL");
  const badEnum = await executeTool("get_summary", { period: "month" }, ctx);
  assert.equal(badEnum.error.code, "INVALID_ARGS");
  const future = await executeTool("get_summary", { period: "day", date: "2026-12-30" }, ctx);
  assert.equal(future.error.code, "INVALID_DATE");
  const emptySearch = await executeTool("search_memories", { query: "" }, ctx);
  assert.equal(emptySearch.error.code, "INVALID_ARGS");
  const tooManyDays = await executeTool("build_doctor_note", { days: 30 }, ctx);
  assert.equal(tooManyDays.error.code, "INVALID_ARGS");
});

test("get_summary 도구: 일간/주간 + compare none", async () => {
  const { ctx } = await setupDemo();
  const day = await executeTool("get_summary", { period: "day" }, ctx);
  assert.equal(day.ok, true);
  assert.equal(day.result.feed.totalMl, 430);
  assert.equal(day.result.comparison.feed.deltaMl, -40);
  assert.equal(day.badge, "오늘 요약 계산");
  const dayNone = await executeTool("get_summary", { period: "day", compare: "none" }, ctx);
  assert.equal(dayNone.result.comparison, null);
  const week = await executeTool("get_summary", { period: "week" }, ctx);
  assert.equal(week.ok, true);
  assert.equal(week.result.daysCount, 7);
  assert.equal(week.badge, "주간 요약 계산");
  const past = await executeTool("get_summary", { period: "day", date: "2026-12-26" }, ctx);
  assert.equal(past.result.feed.totalMl, 470);
});

test("build_doctor_note 도구: 7일 문진표 데이터·텍스트", async () => {
  const { ctx } = await setupDemo();
  const res = await executeTool("build_doctor_note", { days: 7 }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.result.days, 7);
  assert.equal(res.result.from, "2026-12-21");
  assert.equal(res.result.to, "2026-12-27");
  const s = res.result.summary;
  assert.equal(s.tempMaxC, 38.1);
  assert.equal(s.tempMaxLabel, "12-25 22:10");
  assert.equal(s.feverCount, 2);
  assert.equal(s.symptomCount, 2);
  assert.equal(s.feedMlTotal, 4384);
  assert.equal(s.feedCountTotal, 39);
  assert.deepEqual(s.medicationNames.sort(), ["비타민D", "해열제"]);
  assert.equal(s.milestones.length, 2);
  assert.equal(res.result.timelineText.includes("2026-12-21 ~ 2026-12-27"), true);
  assert.equal(res.result.timelineText.includes("하늘이 · 11개월"), true);
  assert.equal(res.result.timelineText.includes("진단·처방이 아닌 병원 방문 전 기록 정리 도구"), true);
  assert.equal(res.result.timelineText.includes("38.1℃"), true);
  assert.equal(res.result.notice.includes("상담하세요"), true);
});

test("search_memories 도구: 결과 필드", async () => {
  const { ctx } = await setupDemo();
  const res = await executeTool("search_memories", { query: "뒤집", types: ["milestone"] }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.result.count >= 1, true);
  assert.equal(res.result.results[0].date, "2026-12-22");
  assert.equal(res.result.results[0].type, "milestone");
  assert.equal(res.result.searchMode, "키워드(BM25)");
});
