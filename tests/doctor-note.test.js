import test from "node:test";
import assert from "node:assert/strict";
import { setupDemo, NOW, DEMO } from "./helpers.js";
import { buildDoctorNote, MEDICAL_NOTICE } from "../src/core/doctor-note.js";
import { MemoryStore, createFamilyRecord } from "../src/core/store.js";

test("7일 문진표: 기간·요약 수치·날짜별 타임라인", async () => {
  const { fam } = await setupDemo();
  const note = buildDoctorNote(fam.events, { days: 7, nowMs: NOW, profile: fam.profile });
  assert.equal(note.days, 7);
  assert.equal(note.from, "2026-12-21");
  assert.equal(note.to, "2026-12-27");
  assert.equal(note.rangeLabel, "12-21 ~ 12-27");
  assert.equal(note.baby.nickname, "하늘이");
  assert.equal(note.baby.ageMonths, 11);
  const s = note.summary;
  assert.equal(s.dayCount, undefined);
  assert.equal(s.activeDays, 7);
  assert.equal(s.eventCount, 127);
  assert.equal(s.feedCountTotal, 39);
  assert.equal(s.feedMlTotal, 4384);
  assert.equal(s.feedAvgPerDay, 5.6);
  assert.equal(s.feedMlAvgPerDay, 626);
  assert.equal(s.foodCountTotal, 14);
  assert.equal(s.diaperPeeTotal, 32);
  assert.equal(s.diaperPooTotal, 6);
  assert.equal(s.tempMaxC, 38.1);
  assert.equal(s.tempMaxLabel, "12-25 22:10");
  assert.equal(s.feverCount, 2);
  assert.equal(s.feverThresholdC, 37.5);
  assert.equal(s.symptomCount, 2);
  assert.deepEqual(s.feverReadings.map((f) => f.valueC), [37.8, 38.1]);
  assert.ok(s.medicationNames.includes("해열제") && s.medicationNames.includes("비타민D"));
  assert.equal(s.milestones.length, 2);
  assert.equal(s.vaccinationNames.length, 0);
});

test("문진표 텍스트: 복사·인쇄용 1장 포맷", async () => {
  const { fam } = await setupDemo();
  const note = buildDoctorNote(fam.events, { days: 7, nowMs: NOW, profile: fam.profile });
  const t = note.timelineText;
  assert.ok(t.startsWith("아기록 · 병원 방문 전 기록 정리"));
  assert.ok(t.includes("하늘이 · 11개월 · 최근 7일: 2026-12-21 ~ 2026-12-27 · 기록 127건"));
  assert.ok(t.includes("기록 기준: 2026-12-27 20:47 (KST)"));
  assert.ok(t.includes("■ 요약 (최근 7일 · 기록 있는 날 7일)"));
  assert.ok(t.includes("· 수유: 하루 평균 5.6회 · 626ml (총 39회 · 4,384ml)"));
  assert.ok(t.includes("· 체온: 최고 38.1℃ (12-25 22:10) · 37.5℃ 이상 2회 · 측정 8회"));
  assert.ok(t.includes("· 증상 메모: 2건 — 12-24 콧물이 나고 미열이 있어요 / 12-25 밤에 두 번 깨서 보챘어요"));
  assert.ok(t.includes("· 첫 순간: 처음 뒤집기(12-22), 첫 이(12-23)"));
  assert.ok(t.includes("12-25 (금)"));
  assert.ok(t.includes("38.1℃ (37.5℃ 이상)"));
  assert.ok(t.includes(`※ ${MEDICAL_NOTICE}`));
  assert.equal(note.notice, MEDICAL_NOTICE);
});

test("3일 문진표: 창이 좁아지면 이전 날짜 기록은 빠진다", async () => {
  const { fam } = await setupDemo();
  const note = buildDoctorNote(fam.events, { days: 3, nowMs: NOW, profile: fam.profile });
  assert.equal(note.from, "2026-12-25");
  assert.equal(note.to, "2026-12-27");
  assert.equal(note.summary.feverCount, 1);
  assert.equal(note.summary.symptomCount, 1);
  assert.equal(note.summary.milestones.length, 0);
});

test("14일 문진표: 첫 웃음(12-15)까지 포함", async () => {
  const { fam } = await setupDemo();
  const note = buildDoctorNote(fam.events, { days: 14, nowMs: NOW, profile: fam.profile });
  assert.equal(note.from, "2026-12-14");
  assert.equal(note.summary.milestones.length, 3);
  assert.deepEqual(note.summary.vaccinationNames, ["독감 2차"]);
});

test("기록 없는 새 가족: 빈 문진표(0으로 나누지 않음, 고지 포함)", async () => {
  const store = new MemoryStore();
  const fam = createFamilyRecord("1234", { nickname: "콩이", ageMonths: 5 }, NOW);
  await store.putFamily("1234", fam);
  const note = buildDoctorNote(fam.events, { days: 7, nowMs: NOW, profile: fam.profile });
  assert.equal(note.summary.eventCount, 0);
  assert.equal(note.summary.feedAvgPerDay, 0);
  assert.equal(note.summary.tempMaxC, null);
  assert.equal(note.baby.nickname, "콩이");
  assert.ok(note.timelineText.includes("기록 없음"));
  assert.ok(note.timelineText.includes("· 체온: 측정 기록 없음"));
  assert.ok(note.timelineText.includes(MEDICAL_NOTICE));
  assert.notEqual(DEMO, "1234");
});
