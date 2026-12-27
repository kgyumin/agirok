import test from "node:test";
import assert from "node:assert/strict";
import {
  kstDateStr,
  kstParts,
  kstIso,
  kstIsoFromParts,
  addDays,
  dayWindow,
  isValidDateStr,
  weekdayKo,
  formatDuration,
  formatKoreanDate,
  formatMmDd,
  parseDateTime,
  minuteDiffOfDay,
  minutesToTimeStr,
  timeStrToMinutes,
} from "../src/core/time.js";

test("KST 달력 좌표: 자정 경계와 요일", () => {
  // UTC 2026-12-26T15:00Z == KST 2026-12-27T00:00
  const ms = Date.parse("2026-12-26T15:00:00Z");
  const p = kstParts(ms);
  assert.equal(p.date, "2026-12-27");
  assert.equal(p.time, "00:00");
  assert.equal(p.weekday, "일");
  // 1분 전은 12-26
  assert.equal(kstDateStr(ms - 60000), "2026-12-26");
  assert.equal(weekdayKo("2026-12-21"), "월");
  assert.equal(weekdayKo("2026-12-27"), "일");
});

test("kstIso / kstIsoFromParts 왕복", () => {
  const iso = kstIsoFromParts({ y: 2026, m: 12, d: 27, hh: 2, mm: 5 });
  assert.equal(iso, "2026-12-27T02:05:00+09:00");
  assert.equal(kstIso(Date.parse(iso)), iso);
});

test("addDays: 월말·연말 경계", () => {
  assert.equal(addDays("2026-12-27", -6), "2026-12-21");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("dayWindow: KST 하루 [00:00, 다음날 00:00)", () => {
  const w = dayWindow("2026-12-27");
  assert.equal(w.fromIso, "2026-12-27T00:00:00+09:00");
  assert.equal(w.toIso, "2026-12-28T00:00:00+09:00");
  assert.equal(w.toMs - w.fromMs, 86400000);
});

test("isValidDateStr", () => {
  assert.equal(isValidDateStr("2026-12-27"), true);
  assert.equal(isValidDateStr("2026-02-30"), false);
  assert.equal(isValidDateStr("2026-12-7"), false);
  assert.equal(isValidDateStr(""), false);
});

test("formatDuration / formatKoreanDate / formatMmDd", () => {
  assert.equal(formatDuration(130), "2시간 10분");
  assert.equal(formatDuration(120), "2시간");
  assert.equal(formatDuration(45), "45분");
  assert.equal(formatDuration(0), "0분");
  assert.equal(formatKoreanDate("2026-12-27"), "12월 27일 (일)");
  assert.equal(formatMmDd("2026-12-07"), "12-07");
});

test("parseDateTime: 오프셋 없으면 KST, Z는 변환, 범위 거부", () => {
  const nowMs = Date.parse("2026-12-27T20:47:00+09:00");
  const a = parseDateTime("2026-12-27T02:00", { nowMs });
  assert.equal(a.ok, true);
  assert.equal(a.iso, "2026-12-27T02:00:00+09:00");
  const b = parseDateTime("2026-12-26T19:00:00Z", { nowMs }); // = KST 12-27 04:00
  assert.equal(b.iso, "2026-12-27T04:00:00+09:00");
  const c = parseDateTime("2026-12-27T11:00:00+09:00", { nowMs }); // 미래(+24h 넘게? 11:00은 과거)
  assert.equal(c.ok, true);
  const future = parseDateTime("2026-12-29T10:00", { nowMs });
  assert.equal(future.ok, false);
  const tooOld = parseDateTime("2026-09-01T10:00", { nowMs });
  assert.equal(tooOld.ok, false);
  const bad = parseDateTime("새벽 2시", { nowMs });
  assert.equal(bad.ok, false);
  const badDate = parseDateTime("2026-02-30T10:00", { nowMs });
  assert.equal(badDate.ok, false);
});

test("timeStrToMinutes / minutesToTimeStr / minuteDiffOfDay", () => {
  assert.equal(timeStrToMinutes("04:30"), 270);
  assert.equal(minutesToTimeStr(270), "04:30");
  assert.equal(minutesToTimeStr(1500), "01:00");
  assert.equal(minuteDiffOfDay("04:00", "2026-12-27T04:10:00+09:00"), 10);
  assert.equal(minuteDiffOfDay("23:55", "2026-12-27T00:05:00+09:00"), 10);
});
