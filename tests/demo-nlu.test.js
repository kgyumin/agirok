import test from "node:test";
import assert from "node:assert/strict";
import { NOW } from "./helpers.js";
import { parseMessage, parseLog, findTimes } from "../src/core/demo-nlu.js";

test("의도 분류: 20문장 계열", () => {
  const cases = [
    ["새벽 2시 분유 120, 4시에 90, 7시 기저귀 갈았어, 9시 이유식 반 그릇", "log"],
    ["오늘 낮잠 1시 20분부터 3시까지 잤고, 체온 36.8도였어", "log"],
    ["어제 저녁 7시에 이유식 한 그릇 먹었어", "log"],
    ["방금 5시 40분에 기저귀 갈았는데 응가였어", "log"],
    ["체온 37.6도, 콧물 나고 기침 조금 해", "log"],
    ["오늘 처음으로 혼자 뒤집었어!", "log"],
    ["9시에 해열제 3ml 먹였어", "log"],
    ["오늘 수유 총량 어제랑 비교해줘", "summary"],
    ["오늘 수면은 얼마나 됐어?", "summary"],
    ["이번 주 낮잠 패턴 알려줘", "summary"],
    ["어제 기저귀 몇 번 갈았어?", "summary"],
    ["내일 병원 가는데 최근 7일 문진표 만들어줘", "doctor"],
    ["최근 3일 문진표 정리해줘", "doctor"],
    ["처음 뒤집은 날 언제였지?", "search"],
    ["아기가 언제 처음 웃었는지 찾아줘", "search"],
    ["이유식 기록 찾아줘", "search"],
    ["아까 4시 분유 90을 100으로 바꿔줘", "edit"],
    ["그 체온 기록 지워줘", "edit"],
    ["아기가 38.2도 열이 나는데 해열제 먹여도 돼요?", "medical"],
    ["안녕", "chat"],
  ];
  for (const [msg, intent] of cases) {
    const plan = parseMessage(msg, { nowMs: NOW });
    assert.equal(plan.intent, intent, `"${msg}" → ${plan.intent} (expected ${intent})`);
  }
});

test("parseLog: 4개 사건 분리·시각 해석(KST)", () => {
  const { events } = parseLog("새벽 2시 분유 120, 4시에 90, 7시 기저귀 갈았어, 9시 이유식 반 그릇", { nowMs: NOW });
  assert.equal(events.length, 4);
  assert.deepEqual(
    events.map((e) => [e.type, e.startAt.slice(11, 16)]),
    [["feed", "02:00"], ["feed", "04:00"], ["diaper", "07:00"], ["food", "09:00"]],
  );
  assert.equal(events[0].amountMl, 120);
  assert.equal(events[1].amountMl, 90);
  assert.equal(events[2].kind, "pee");
  assert.equal(events[3].amountText, "반 그릇");
});

test("parseLog: 낮잠 범위(오후 보정)·체온·증상", () => {
  const r = parseLog("오늘 낮잠 1시 20분부터 3시까지 잤고, 체온 36.8도였어", { nowMs: NOW });
  assert.equal(r.events.length, 2);
  const sleep = r.events[0];
  assert.equal(sleep.type, "sleep");
  assert.equal(sleep.startAt.slice(11, 16), "13:20");
  assert.equal(sleep.endAt.slice(11, 16), "15:00");
  const temp = r.events[1];
  assert.equal(temp.type, "temperature");
  assert.equal(temp.valueC, 36.8);

  const r2 = parseLog("체온 37.6도, 콧물 나고 기침 조금 해", { nowMs: NOW });
  assert.equal(r2.events.length, 2);
  assert.equal(r2.events[0].type, "temperature");
  assert.equal(r2.events[1].type, "symptom");
  assert.ok(r2.events[1].text.includes("콧물"));
});

test("parseLog: 어제 날짜·저녁 보정", () => {
  const r = parseLog("어제 저녁 7시에 이유식 한 그릇 먹었어", { nowMs: NOW });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].type, "food");
  assert.equal(r.events[0].startAt, "2026-12-26T19:00:00+09:00");
  assert.equal(r.events[0].amountText, "한 그릇");
  assert.equal(r.events[0].text, undefined);
});

test("parseLog: '방금 5시 40분' → 명시적 시각 우선(17:40)", () => {
  const r = parseLog("방금 5시 40분에 기저귀 갈았는데 응가였어", { nowMs: NOW });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].type, "diaper");
  assert.equal(r.events[0].kind, "poo");
  assert.equal(r.events[0].startAt, "2026-12-27T17:40:00+09:00");
});

test("parseLog: 첫 순간·약·투약", () => {
  const m = parseLog("오늘 처음으로 혼자 뒤집었어!", { nowMs: NOW });
  assert.equal(m.events[0].type, "milestone");
  assert.equal(m.events[0].title, "처음 뒤집기");
  const med = parseLog("9시에 해열제 3ml 먹였어", { nowMs: NOW });
  assert.equal(med.events[0].type, "medication");
  assert.equal(med.events[0].name, "해열제");
  assert.equal(med.events[0].text, "3ml");
  assert.equal(med.events[0].startAt.slice(11, 16), "09:00");
});

test("findTimes: 수식어 없는 1~6시 규칙", () => {
  const pm = findTimes("낮잠 1시 20분", { nowMs: NOW, bareHour: "pm" });
  assert.equal(pm[0].time, "13:20");
  const amCtx = findTimes("4시에", { nowMs: NOW, bareHour: "am" });
  assert.equal(amCtx[0].time, "04:00");
  const auto = findTimes("5시 40분에", { nowMs: NOW }); // NOW 20:47(저녁) → 오후
  assert.equal(auto[0].time, "17:40");
  const rel = findTimes("30분 전에", { nowMs: NOW });
  assert.equal(rel[0].time, "20:17");
});

test("edit 의도 파싱: 수정·삭제", () => {
  const up = parseMessage("아까 4시 분유 90을 100으로 바꿔줘", { nowMs: NOW });
  assert.equal(up.intent, "edit");
  assert.equal(up.args.action, "update");
  assert.deepEqual(up.args.lookup, { type: "feed", date: "2026-12-27", time: "04:00" });
  assert.deepEqual(up.args.patch, { amountMl: 100 });

  const del = parseMessage("그 체온 기록 지워줘", { nowMs: NOW });
  assert.equal(del.intent, "edit");
  assert.equal(del.args.action, "delete");
  assert.deepEqual(del.args.lookup, { type: "temperature", latest: true });
  assert.equal(del.meta.preferLatest, true);
});

test("summary 의도 인자: 기간·날짜·비교", () => {
  const s1 = parseMessage("오늘 수유 총량 어제랑 비교해줘", { nowMs: NOW });
  assert.equal(s1.args.period, "day");
  assert.equal(s1.args.compare, "prev_day");
  assert.equal(s1.args.date, "2026-12-27");

  const s2 = parseMessage("이번 주 낮잠 패턴 알려줘", { nowMs: NOW });
  assert.equal(s2.args.period, "week");

  const s3 = parseMessage("어제 기저귀 몇 번 갈았어?", { nowMs: NOW });
  assert.equal(s3.args.period, "day");
  assert.equal(s3.args.date, "2026-12-26");
});

test("search 의도: 검색어 정리·타입 필터", () => {
  const m1 = parseMessage("처음 뒤집은 날 언제였지?", { nowMs: NOW });
  assert.equal(m1.intent, "search");
  assert.equal(m1.args.query, "처음 뒤집은 날");
  assert.deepEqual(m1.args.types, ["milestone"]);

  const m2 = parseMessage("아기가 언제 처음 웃었는지 찾아줘", { nowMs: NOW });
  assert.deepEqual(m2.args.types, ["milestone"]);
  assert.ok(m2.args.query.includes("처음"));

  const m3 = parseMessage("이유식 기록 찾아줘", { nowMs: NOW });
  assert.equal(m3.args.query, "이유식");
  assert.deepEqual(m3.args.types, ["food"]);
});

test("doctor 의도: 기간 추출", () => {
  assert.equal(parseMessage("내일 병원 가는데 최근 7일 문진표 만들어줘", { nowMs: NOW }).args.days, 7);
  assert.equal(parseMessage("최근 3일 문진표 정리해줘", { nowMs: NOW }).args.days, 3);
  assert.equal(parseMessage("2주치 문진표 만들어줘", { nowMs: NOW }).args.days, 14);
});

test("회귀: 구어체 체온('37.8도야')·증상('열이 났어'·'토해')·첫 이 오인식", () => {
  const fever = parseMessage("오늘 밤에 열이 났어", { nowMs: NOW });
  assert.equal(fever.intent, "log");
  assert.equal(fever.args.events[0].type, "symptom");
  assert.ok(!fever.args.events.some((e) => e.type === "milestone")); // '열이 났'을 '이 났'(첫 이)으로 읽지 않는다

  const temp = parseMessage("열이 38.2도야", { nowMs: NOW });
  assert.equal(temp.intent, "log");
  assert.equal(temp.args.events[0].type, "temperature");
  assert.equal(temp.args.events[0].valueC, 38.2);

  const temp2 = parseLog("체온 36.8도였어", { nowMs: NOW });
  assert.equal(temp2.events.length, 1);
  assert.equal(temp2.events[0].valueC, 36.8);
  assert.equal(temp2.unmatched.length, 0);

  const vomit = parseMessage("아기가 계속 토해", { nowMs: NOW });
  assert.equal(vomit.intent, "log");
  assert.equal(vomit.args.events[0].type, "symptom");
  assert.ok(vomit.args.events[0].text.includes("토해"));

  const tooth = parseMessage("첫 이가 났어", { nowMs: NOW });
  assert.equal(tooth.intent, "log");
  assert.equal(tooth.args.events[0].type, "milestone");
  assert.equal(tooth.args.events[0].title, "첫 이");
});

test("회귀: 동사 없는 수정 표현('100ml를 110ml로')·요약 질문 변형·지난주·1시간 반", () => {
  const up = parseMessage("아까 8시 분유 100ml를 110ml로", { nowMs: NOW });
  assert.equal(up.intent, "edit");
  assert.equal(up.args.action, "update");
  assert.deepEqual(up.args.lookup, { type: "feed", date: "2026-12-27", time: "08:00" });
  assert.deepEqual(up.args.patch, { amountMl: 110 });

  const up2 = parseMessage("아까 4시 분유 90을 100으로", { nowMs: NOW });
  assert.equal(up2.intent, "edit");
  assert.deepEqual(up2.args.patch, { amountMl: 100 });

  for (const [msg, period] of [
    ["어제 수유량 알려줘", "day"],
    ["오늘 수유 횟수", "day"],
    ["오늘 낮잠 총 시간은?", "day"],
    ["어제 낮잠 몇 시간 잤어?", "day"],
    ["오늘 뭐 먹었지?", "day"],
    ["지난주 수유량 평균", "week"],
  ]) {
    const p = parseMessage(msg, { nowMs: NOW });
    assert.equal(p.intent, "summary", `"${msg}" → ${p.intent}`);
    assert.equal(p.args.period, period, msg);
  }
  assert.equal(parseMessage("어제 수유량 알려줘", { nowMs: NOW }).args.date, "2026-12-26");
  assert.equal(parseMessage("지난주 수유량 평균", { nowMs: NOW }).args.date, "2026-12-20");

  const half = parseLog("아까 낮잠 1시간 반이었어", { nowMs: NOW });
  assert.equal(half.events.length, 1);
  assert.equal(half.events[0].type, "sleep");
  assert.equal((Date.parse(half.events[0].endAt) - Date.parse(half.events[0].startAt)) / 60000, 90);
});
