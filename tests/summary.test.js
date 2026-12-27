import test from "node:test";
import assert from "node:assert/strict";
import { setupDemo, NOW } from "./helpers.js";
import { computeDaySummary, computeWeekSummary, formatSignedNumber } from "../src/core/summary.js";
import { dayWindow } from "../src/core/time.js";

test("오늘(2026-12-27, 20:47 기준) 일간 요약 — 시드 수치와 일치", async () => {
  const { fam } = await setupDemo();
  const s = computeDaySummary(fam.events, { date: "2026-12-27", nowMs: NOW });
  assert.equal(s.feed.count, 4);
  assert.equal(s.feed.totalMl, 430);
  assert.equal(s.feed.avgIntervalMin, 190);
  assert.equal(s.feed.avgIntervalLabel, "3시간 10분");
  assert.equal(s.feed.firstAt, "02:00");
  assert.equal(s.feed.lastAt, "11:30");
  assert.equal(s.sleep.totalMin, 130);
  assert.equal(s.sleep.totalLabel, "2시간 10분");
  assert.equal(s.sleep.napCount, 2);
  assert.equal(s.sleep.longestMin, 80);
  assert.equal(s.diaper.total, 3);
  assert.equal(s.diaper.pee, 2);
  assert.equal(s.diaper.poo, 1);
  assert.equal(s.temperature.latestC, 36.8);
  assert.equal(s.temperature.latestAt, "09:00");
  assert.equal(s.temperature.maxC, 36.8);
  assert.equal(s.food.count, 2);
  assert.equal(s.eventCount, 12);
  assert.equal(s.meta.computedBy, "code");
});

test("어제 같은 시각까지 비교 (오늘이면 same_time)", async () => {
  const { fam } = await setupDemo();
  const s = computeDaySummary(fam.events, { date: "2026-12-27", nowMs: NOW });
  const c = s.comparison;
  assert.equal(c.mode, "same_time");
  assert.equal(c.cutoffTime, "20:47");
  assert.equal(c.vsDate, "2026-12-26");
  assert.equal(c.prev.feedMl, 470);
  assert.equal(c.prev.feedCount, 5);
  assert.equal(c.feed.deltaMl, -40);
  assert.equal(c.feed.deltaCount, -1);
  assert.equal(c.prev.sleepMin, 170); // 어제 21:10 밤잠은 20:47 이후라 제외
  assert.equal(c.sleep.deltaMin, -40);
  assert.equal(c.prev.diaperTotal, 4);
  assert.equal(c.diaper.deltaTotal, -1);
});

test("과거 날짜는 하루 전체 비교(full_day)", async () => {
  const { fam } = await setupDemo();
  const s = computeDaySummary(fam.events, { date: "2026-12-26", nowMs: NOW });
  assert.equal(s.isToday, false);
  assert.equal(s.feed.totalMl, 470);
  assert.equal(s.feed.count, 5);
  assert.equal(s.sleep.totalMin, 740); // 낮잠 100+70 + 밤잠 570
  assert.equal(s.diaper.total, 5);
  assert.equal(s.comparison.mode, "full_day");
  assert.equal(s.comparison.vsDate, "2026-12-25");
  assert.equal(s.comparison.prev.feedMl, 685);
});

test("compare=none 이면 비교 생략", async () => {
  const { fam } = await setupDemo();
  const s = computeDaySummary(fam.events, { date: "2026-12-27", nowMs: NOW, compare: "none" });
  assert.equal(s.comparison, null);
});

test("기간 필터: KST 자정 경계 — 다른 날 이벤트는 제외된다", () => {
  const events = [
    { id: "a", type: "feed", method: "formula", amountMl: 100, startAt: "2026-12-26T23:59:00+09:00" },
    { id: "b", type: "feed", method: "formula", amountMl: 200, startAt: "2026-12-27T00:00:00+09:00" },
    { id: "c", type: "feed", method: "formula", amountMl: 300, startAt: "2026-12-27T23:59:00+09:00" },
    { id: "d", type: "feed", method: "formula", amountMl: 400, startAt: "2026-12-28T00:00:00+09:00" },
  ];
  const s = computeDaySummary(events, { date: "2026-12-27", nowMs: Date.parse("2026-12-28T12:00:00+09:00"), compare: "none" });
  assert.equal(s.feed.count, 2);
  assert.equal(s.feed.totalMl, 500);
  assert.deepEqual(s.events.map((e) => e.id), ["b", "c"]);
});

test("미래 이벤트(now 이후)는 집계하지 않는다", () => {
  const events = [
    { id: "a", type: "feed", method: "formula", amountMl: 100, startAt: "2026-12-27T10:00:00+09:00" },
    { id: "b", type: "feed", method: "formula", amountMl: 200, startAt: "2026-12-27T22:00:00+09:00" },
  ];
  const s = computeDaySummary(events, { date: "2026-12-27", nowMs: Date.parse("2026-12-27T12:00:00+09:00"), compare: "none" });
  assert.equal(s.feed.count, 1);
  assert.equal(s.feed.totalMl, 100);
});

test("주간 요약: 7일 창·합계·하루 평균·이전 7일 비교 — 독립 계산과 대조", async () => {
  const { fam } = await setupDemo();
  const w = computeWeekSummary(fam.events, { endDate: "2026-12-27", nowMs: NOW });
  assert.equal(w.daysCount, 7);
  assert.equal(w.from, "2026-12-21");
  assert.equal(w.to, "2026-12-27");
  assert.equal(w.days.length, 7);
  assert.equal(w.days[6].date, "2026-12-27");
  assert.equal(w.days[6].feedMl, 430);
  assert.equal(w.days[5].date, "2026-12-26");
  assert.equal(w.days[5].feedMl, 470);
  assert.equal(w.averages.daysWithData, 7);

  // 독립 계산(다른 경로): 이벤트 배열을 직접 필터링해 합산
  const from = dayWindow("2026-12-21").fromMs;
  const to = dayWindow("2026-12-27").toMs;
  const feedMl = fam.events
    .filter((e) => e.type === "feed" && Date.parse(e.startAt) >= from && Date.parse(e.startAt) < to)
    .reduce((a, e) => a + (e.amountMl ?? 0), 0);
  assert.equal(w.totals.feedMl, feedMl);
  assert.equal(w.averages.feedMlPerDay, Math.round(feedMl / 7));
  assert.equal(w.days.reduce((a, d) => a + d.feedMl, 0), feedMl);
  const sleepMin = fam.events
    .filter((e) => e.type === "sleep" && Date.parse(e.startAt) >= from && Date.parse(e.startAt) < to)
    .reduce((a, e) => a + e.durationMin, 0);
  assert.equal(w.totals.sleepMin, sleepMin);
  assert.equal(w.averages.sleepMinPerDay, Math.round(sleepMin / 7));
  assert.equal(w.temperature.maxC, 38.1);
  assert.equal(w.temperature.feverCount, 2);
  assert.equal(w.temperature.feverThresholdC, 37.5);
  assert.ok(w.comparison && typeof w.comparison.deltas.feedMl === "number");
  assert.equal(w.milestoneCount, 2); // 처음 뒤집기(12-22), 첫 이(12-23)
});

test("주간 요약: 데이터 없는 새 가족은 0으로 나누지 않는다", () => {
  const w = computeWeekSummary([], { endDate: "2026-12-27", nowMs: NOW });
  assert.equal(w.totals.feedMl, 0);
  assert.equal(w.averages.daysWithData, 0);
  assert.equal(w.averages.feedMlPerDay, 0);
  assert.equal(w.temperature.maxC, null);
  assert.equal(w.feed.avgIntervalMin, null);
});

test("주간 평균 수유 간격: 12시간 넘는 공백은 제외", () => {
  const events = [
    { id: "1", type: "feed", amountMl: 100, startAt: "2026-12-27T02:00:00+09:00" },
    { id: "2", type: "feed", amountMl: 100, startAt: "2026-12-27T05:00:00+09:00" }, // 180분
    { id: "3", type: "feed", amountMl: 100, startAt: "2026-12-27T07:00:00+09:00" }, // 120분
    { id: "4", type: "feed", amountMl: 100, startAt: "2026-12-27T19:30:00+09:00" }, // 750분 > 720 → 제외
  ];
  const s = computeDaySummary(events, { date: "2026-12-27", nowMs: NOW, compare: "none" });
  assert.equal(s.feed.avgIntervalMin, 150);
  assert.equal(formatSignedNumber(-40, "ml"), "-40ml");
});
