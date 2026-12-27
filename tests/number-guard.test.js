import test from "node:test";
import assert from "node:assert/strict";
import { extractNumbers, collectNumbers, checkNumbers, sanitizeNumbers } from "../src/core/number-guard.js";
import { buildContextNumbers } from "../src/core/prompts.js";
import { NOW } from "./helpers.js";

test("extractNumbers: 정수·소수·콤마 숫자", () => {
  const nums = extractNumbers("수유 4회 430ml, 1,230ml, 체온 36.8℃, 2026-12-27 20:47");
  const values = nums.map((n) => n.value);
  assert.ok(values.includes(4));
  assert.ok(values.includes(430));
  assert.ok(values.includes(1230));
  assert.ok(values.includes(36.8));
  assert.ok(values.includes(2026));
  assert.ok(values.includes(20));
  assert.ok(values.includes(47));
});

test("collectNumbers: 중첩 객체·문자열에서 모으고 embedding 은 건너뛴다", () => {
  const set = collectNumbers({
    a: 430,
    b: { c: "총 4,384ml", d: [-40, 37.5] },
    list: [{ x: 12 }, { y: "09:00" }],
    embedding: [0.123456, 0.9],
  });
  assert.ok(set.has(430) && set.has(4384) && set.has(40) && set.has(37.5) && set.has(12) && set.has(9) && set.has(0));
  assert.equal(set.has(0.123456), false);
});

test("checkNumbers: 도구 결과에 있는 숫자만 통과", () => {
  const allowed = collectNumbers({ feed: { count: 4, totalMl: 430, avgIntervalLabel: "3시간 10분" }, delta: -40, latestC: 36.8 });
  assert.equal(checkNumbers("오늘 수유는 4회 430ml, 평균 간격 3시간 10분이에요.", allowed).ok, true);
  assert.equal(checkNumbers("어제보다 40ml 적고 최근 체온은 36.8℃예요.", allowed).ok, true);
  const bad = checkNumbers("오늘 수유는 4회 512ml예요.", allowed);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.violations.map((v) => v.token), ["512"]);
});

test("checkNumbers: 0.1 단위 소수·천단위 콤마 처리", () => {
  const allowed = collectNumbers({ total: 1230, temp: 37.5 });
  assert.equal(checkNumbers("총 1,230ml, 37.5℃", allowed).ok, true);
  assert.equal(checkNumbers("총 1230ml, 37.7℃", allowed).ok, false);
});

test("sanitizeNumbers: 위반 숫자 가림 + 안내 문구", () => {
  const out = sanitizeNumbers("총 512ml이고 430ml예요.", [{ token: "512", value: 512 }]);
  assert.equal(out.includes("512"), false);
  assert.ok(out.includes("□"));
  assert.ok(out.includes("430"));
  assert.ok(out.includes("확인되지 않은 수치"));
});

test("buildContextNumbers: 현재 시각·개월 수는 허용", () => {
  const set = buildContextNumbers({ profile: { nickname: "하늘이", ageMonths: 11 } }, NOW);
  for (const v of [2026, 12, 27, 20, 47, 11]) assert.ok(set.has(v), String(v));
  assert.equal(set.has(999), false);
});
