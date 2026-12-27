// 가상 데모 데이터 — '하늘이 · 11개월' (실제 아이 이름·생일·연락처 등 개인정보 0건)
// 최근 14일치 수유·이유식·수면·기저귀·체온·약·예방접종·첫 순간·증상·메모를 결정적으로 생성한다.
import { kstDateStr, addDays, kstIsoFromParts, kstParts, MINUTE_MS } from "./time.js";

export const DEMO_CODE = "0000";
export const DEMO_PROFILE = { nickname: "하늘이", ageMonths: 11 };
export const SEED_DAYS = 14;

function isoAt(dateStr, minutesFromMidnight) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dayOffset = Math.floor(minutesFromMidnight / 1440);
  const rem = ((minutesFromMidnight % 1440) + 1440) % 1440;
  const base = new Date(Date.UTC(y, m - 1, d + dayOffset));
  return kstIsoFromParts({
    y: base.getUTCFullYear(),
    m: base.getUTCMonth() + 1,
    d: base.getUTCDate(),
    hh: Math.floor(rem / 60),
    mm: rem % 60,
  });
}

function hm(str) {
  const [h, m] = str.split(":").map(Number);
  return h * 60 + m;
}

// 결정적 의사난수
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 오늘(데모 기준일) 고정 기록 — 기획안 4.6의 예시 수치와 맞춘 값:
// 수유 4회 430ml · 평균 간격 3시간 10분 · 낮잠 2시간 10분 · 기저귀 3회 · 최근 체온 36.8℃
const TODAY_PLAN = [
  ["02:00", "feed", { method: "formula", amountMl: 120 }],
  ["04:00", "feed", { method: "formula", amountMl: 90 }],
  ["07:00", "diaper", { kind: "pee" }],
  ["07:30", "feed", { method: "formula", amountMl: 110 }],
  ["09:00", "temperature", { valueC: 36.8 }],
  ["09:30", "sleep", { endAtHm: "10:50" }],
  ["10:50", "diaper", { kind: "pee" }],
  ["11:30", "feed", { method: "formula", amountMl: 110 }],
  ["11:50", "food", { amountText: "반 그릇", text: "소고기죽" }],
  ["13:20", "sleep", { endAtHm: "14:10" }],
  ["14:20", "diaper", { kind: "poo" }],
  ["17:30", "food", { amountText: "반 그릇", text: "단호박죽" }],
];

// 어제 고정 기록 — '어제 같은 시각(20:47)까지' 수유 5회 470ml(오늘 430ml 대비 −40ml),
// 기저귀 4회(하루 전체 5회), 낮잠 170분(오늘 130분 대비 −40분)
const YESTERDAY_PLAN = [
  ["01:40", "feed", { method: "formula", amountMl: 110 }],
  ["05:20", "feed", { method: "formula", amountMl: 90 }],
  ["07:10", "diaper", { kind: "pee" }],
  ["08:30", "feed", { method: "formula", amountMl: 100 }],
  ["09:20", "sleep", { endAtHm: "11:00" }],
  ["11:10", "diaper", { kind: "pee" }],
  ["12:10", "feed", { method: "formula", amountMl: 90 }],
  ["12:40", "food", { amountText: "반 그릇", text: "소고기죽" }],
  ["13:40", "sleep", { endAtHm: "14:50" }],
  ["15:10", "diaper", { kind: "pee" }],
  ["17:10", "food", { amountText: "한 그릇", text: "닭고기죽" }],
  ["18:20", "diaper", { kind: "pee" }],
  ["18:40", "feed", { method: "formula", amountMl: 80 }],
  ["21:10", "sleep", { endAtNextDayHm: "06:40" }],
  ["21:30", "diaper", { kind: "pee" }],
];

const FOOD_MENUS = ["소고기죽", "단호박죽", "브로콜리죽", "닭고기죽", "애호박죽"];

function genericDay(date, rng) {
  const r = (min, max) => min + Math.floor(rng() * (max - min + 1));
  const specs = [];
  const add = (minutes, type, fields = {}) => specs.push({ minutes, type, fields });

  // 수면(밤잠): 21:10~21:40 시작, 다음 날 06:30~07:10 기상 (9시간 전후)
  const nightStart = r(1270, 1300); // 21:10 ~ 21:40
  const nightDur = r(560, 590); // 9h20m ~ 9h50m
  add(nightStart, "sleep", { endAtMinutes: nightStart + nightDur });

  // 새벽 수유 1회
  add(r(70, 230), "feed", { method: "formula", amountMl: r(90, 150) });
  // 아침 수유
  add(r(420, 500), "feed", { method: "formula", amountMl: r(110, 160) });
  // 기저귀
  add(r(420, 440), "diaper", { kind: "pee" });
  // 체온 측정
  add(r(510, 570), "temperature", { valueC: Math.round((36.4 + rng() * 0.5) * 10) / 10 });
  // 오전 낮잠
  const nap1 = r(560, 610);
  add(nap1, "sleep", { endAtMinutes: nap1 + r(55, 95) });
  // 기저귀
  add(r(640, 680), "diaper", { kind: "pee" });
  // 점심 수유
  add(r(690, 740), "feed", { method: "formula", amountMl: r(110, 150) });
  // 이유식 1
  add(r(710, 730), "food", { amountText: "반 그릇", text: FOOD_MENUS[r(0, FOOD_MENUS.length - 1)] });
  // 기저귀(대변)
  add(r(750, 800), "diaper", { kind: "poo" });
  // 오후 낮잠
  const nap2 = r(800, 850);
  add(nap2, "sleep", { endAtMinutes: nap2 + r(45, 80) });
  // 기저귀
  add(r(900, 930), "diaper", { kind: "pee" });
  // 오후 수유
  add(r(940, 1000), "feed", { method: "formula", amountMl: r(100, 140) });
  // 이유식 2
  add(r(1040, 1060), "food", { amountText: "한 그릇", text: FOOD_MENUS[r(0, FOOD_MENUS.length - 1)] });
  // 기저귀
  add(r(1110, 1130), "diaper", { kind: "pee" });
  // 저녁 수유
  add(r(1170, 1220), "feed", { method: "formula", amountMl: r(90, 130) });
  // 기저귀
  add(r(1260, 1280), "diaper", { kind: "pee" });
  // 늦은 수유(80%)
  if (rng() < 0.8) add(r(1350, 1380), "feed", { method: "formula", amountMl: r(90, 120) });

  return specs;
}

/** daysAgo >= 2 인 날의 추가 메모/사건 */
function extrasFor(daysAgo, date) {
  const add = (hmStr, type, fields = {}) => ({ date, hm: hmStr, type, fields });
  switch (daysAgo) {
    case 1:
      return [add("15:40", "memo", { text: "낮잠이 짧아져서 오후에 보채는 시간이 길었다." })];
    case 2: // 어제-1 (12-25): 미열 + 보챔 + 해열제
      return [
        add("09:00", "medication", { name: "비타민D", text: "1방울" }),
        add("22:10", "temperature", { valueC: 38.1 }),
        add("22:20", "symptom", { text: "밤에 두 번 깨서 보챘어요" }),
        add("22:40", "medication", { name: "해열제", text: "3ml" }),
      ];
    case 3: // 12-24: 콧물 + 미열
      return [
        add("18:20", "temperature", { valueC: 37.8 }),
        add("18:30", "symptom", { text: "콧물이 나고 미열이 있어요" }),
      ];
    case 4: // 12-23: 첫 이
      return [
        add("09:00", "medication", { name: "비타민D", text: "1방울" }),
        add("09:30", "milestone", { title: "첫 이", text: "아래 앞니 두 개가 하얗게 보이기 시작했다." }),
      ];
    case 5: // 12-22: 처음 뒤집기
      return [
        add("12:40", "memo", { text: "이유식에 브로콜리 넣었는데 잘 먹었다." }),
        add("16:30", "milestone", { title: "처음 뒤집기", text: "오늘 처음으로 혼자 뒤집었다. 한 번 성공하고 뿌듯한 표정을 지었다." }),
      ];
    case 7: // 12-20
      return [add("20:10", "memo", { text: "기저귀를 갈 때마다 배를 보여주고 웃는다." })];
    case 8: // 12-19
      return [add("14:00", "vaccination", { name: "독감 2차" })];
    case 12: // 12-15: 처음 웃음
      return [add("10:20", "milestone", { title: "처음 웃음", text: "아빠 얼굴을 보고 처음으로 소리 내어 웃었다." })];
    default:
      return [];
  }
}

function buildSpecsForDay(date, daysAgo, nowMs) {
  const specs = [];
  if (daysAgo === 0) {
    for (const [hmStr, type, fields] of TODAY_PLAN) specs.push({ date, hm: hmStr, type, fields });
  } else if (daysAgo === 1) {
    for (const [hmStr, type, fields] of YESTERDAY_PLAN) specs.push({ date, hm: hmStr, type, fields });
  } else {
    const rng = mulberry32(20261227 + daysAgo * 7919);
    for (const s of genericDay(date, rng)) {
      specs.push({ date, minutes: s.minutes, type: s.type, fields: s.fields });
    }
    specs.push(...extrasFor(daysAgo, date));
  }
  return specs;
}

function toEvent(spec, seq, nowMs) {
  const startMinutes = spec.minutes != null ? spec.minutes : hm(spec.hm);
  const startIso = isoAt(spec.date, startMinutes);
  const f = { ...spec.fields };
  let endAt;
  if (f.endAtHm) {
    endAt = isoAt(spec.date, hm(f.endAtHm));
    delete f.endAtHm;
  } else if (f.endAtNextDayHm) {
    endAt = isoAt(addDays(spec.date, 1), hm(f.endAtNextDayHm));
    delete f.endAtNextDayHm;
  } else if (f.endAtMinutes != null) {
    endAt = isoAt(spec.date, f.endAtMinutes);
    delete f.endAtMinutes;
  }
  const ev = { id: `evt_s${spec.daysAgo ?? "x"}_${String(seq).padStart(2, "0")}`, type: spec.type, startAt: startIso };
  if (endAt) {
    ev.endAt = endAt;
    ev.durationMin = Math.round((Date.parse(endAt) - Date.parse(startIso)) / MINUTE_MS);
  }
  Object.assign(ev, f);
  ev.origin = "seed";
  ev.createdAt = startIso;
  ev.updatedAt = startIso;
  return ev;
}

/**
 * 가상 아기 '하늘이'의 최근 14일 이벤트를 만든다 (현재 시각까지 지난 기록만 포함).
 * @param {number} nowMs
 * @returns {object[]}
 */
export function buildDemoEvents(nowMs) {
  const today = kstDateStr(nowMs);
  const events = [];
  for (let daysAgo = 0; daysAgo < SEED_DAYS; daysAgo += 1) {
    const date = addDays(today, -daysAgo);
    const specs = buildSpecsForDay(date, daysAgo, nowMs);
    let seq = 1;
    for (const spec of specs) {
      const ev = toEvent({ ...spec, daysAgo }, seq, nowMs);
      seq += 1;
      if (Date.parse(ev.startAt) > nowMs) continue; // 아직 오지 않은 시각의 기록은 넣지 않는다
      events.push(ev);
    }
  }
  events.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  return events;
}

export { kstParts };
