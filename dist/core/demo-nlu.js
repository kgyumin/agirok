// 데모 모드(규칙 기반) 한국어 문장 파서 — 키가 없거나 AI 호출이 실패해도
// '한 줄 → 도구 호출 → 구조화'가 실제로 동작하도록 LLM 대신 의도를 규칙으로 해석한다.
import { kstParts, kstDateStr, addDays, kstIsoFromParts, DAY_MS, MINUTE_MS } from "./time.js";
import { detectMedicalIntent } from "./safety.js";

const MOD_WORDS = ["오전", "오후", "새벽", "아침", "점심", "저녁", "밤", "낮"];

function dayWordOffset(text) {
  if (/(엊그제|그제)/.test(text)) return -2;
  if (/오늘/.test(text)) return 0;
  if (/(어제|어저께)/.test(text)) return -1;
  return null;
}

function to24(h, mod) {
  if (!mod) return h;
  if (mod === "오전" || mod === "새벽" || mod === "아침") return h === 12 ? 0 : h;
  if (mod === "오후" || mod === "점심" || mod === "저녁" || mod === "낮") return h === 12 ? 12 : h < 12 ? h + 12 : h;
  if (mod === "밤") return h === 12 ? 0 : h < 12 ? h + 12 : h;
  return h;
}

/**
 * 문장에서 시각 표현을 찾아 [{start, end, ms, abs, time, date}] 로 돌려준다.
 */
export function findTimes(clause, { nowMs, dayOffset = 0, bareHour = "auto" }) {
  const today = kstDateStr(nowMs);
  const tokens = [];
  const overlaps = (s, e) => tokens.some((t) => !(e <= t.start || s >= t.end));
  const add = (re, kind) => {
    for (const m of clause.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlaps(start, end)) continue;
      tokens.push({ start, end, kind, g: m.slice(1), text: m[0] });
    }
  };
  // 상대 시간 먼저(겹침 우선)
  add(/(\d{1,2})\s*시간\s*(?:(\d{1,2})\s*분)?\s*전/g, "relDur");
  add(/(\d{1,2})\s*분\s*전/g, "relMin");
  add(/(방금|조금\s*전)/g, "now");
  add(
    new RegExp(`(오전|오후|새벽|아침|점심|저녁|밤|낮)\\s*(\\d{1,2})\\s*시(?!간)(?:\\s*(?:(\\d{1,2})\\s*분|(반)))?`, "g"),
    "siMod",
  );
  add(/(오전|오후|새벽|아침|점심|저녁|밤|낮)?\s*(\d{1,2})\s*:\s*(\d{2})/g, "colon");
  add(/(\d{1,2})\s*시(?!간)(?:\s*(?:(\d{1,2})\s*분|(반)))?/g, "si");

  const out = [];
  for (const t of tokens) {
    let ms = null;
    let abs = true;
    if (t.kind === "relDur") {
      const h = Number(t.g[0]);
      const m = t.g[1] ? Number(t.g[1]) : 0;
      ms = nowMs - (h * 60 + m) * MINUTE_MS;
      abs = false;
    } else if (t.kind === "relMin") {
      ms = nowMs - Number(t.g[0]) * MINUTE_MS;
      abs = false;
    } else if (t.kind === "now") {
      ms = nowMs;
      abs = false;
    } else {
      let mod = null;
      let h;
      let m;
      if (t.kind === "siMod") {
        mod = t.g[0];
        h = Number(t.g[1]);
        m = t.g[2] ? Number(t.g[2]) : t.g[3] ? 30 : 0;
      } else if (t.kind === "colon") {
        mod = MOD_WORDS.includes(t.g[0]) ? t.g[0] : null;
        h = Number(t.g[1]);
        m = Number(t.g[2]);
      } else {
        h = Number(t.g[0]);
        m = t.g[1] ? Number(t.g[1]) : t.g[2] ? 30 : 0;
        // 수식어 없는 1~6시: 낮잠·점심 같은 단서가 있으면 오후, 새벽 맥락이면 새벽,
        // 그 외에는 현재 시각이 오후·저녁이면 오후로 본다.
        if (h >= 1 && h <= 6) {
          if (bareHour === "pm") h += 12;
          else if (bareHour === "auto" && kstParts(nowMs).hh >= 12) h += 12;
        }
      }
      if (h > 23 || m > 59) continue;
      const h24 = to24(h, mod);
      if (h24 > 23) continue;
      const baseDate = addDays(today, dayOffset);
      ms = Date.parse(`${baseDate}T00:00:00+09:00`) + (h24 * 60 + m) * MINUTE_MS;
      if (dayOffset === 0 && ms > nowMs + 30 * MINUTE_MS) ms -= DAY_MS; // 미래 시각이면 어제로
    }
    if (ms != null && ms <= nowMs + 30 * MINUTE_MS) {
      const p = kstParts(ms);
      out.push({ start: t.start, end: t.end, ms, abs, kind: t.kind, time: p.time, date: p.date, text: t.text });
    }
  }
  out.sort((a, b) => a.start - b.start);
  // '방금' 같은 표현과 명시적 시각이 함께 있으면 명시적 시각을 우선한다
  if (out.some((t) => t.abs)) {
    return out.filter((t) => t.kind !== "now");
  }
  return out;
}

function splitClauses(text) {
  return String(text)
    .split(/\s*(?:,|、|\n|;|\/|그리고|그런데|근데)\s*|(?<!\d)\.(?!\d)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function withTime(times, nowMs) {
  const startMs = times.length > 0 ? times[0].ms : nowMs;
  return { startAt: kstIsoFromPartsFromMs(startMs) };
}

function kstIsoFromPartsFromMs(ms) {
  const p = kstParts(ms);
  return kstIsoFromParts({ y: p.y, m: p.m, d: p.d, hh: p.hh, mm: p.mm });
}

function findFeedAmount(text) {
  const m = text.match(/(\d{2,3})\s*(?:ml|mL|밀리|미리|cc)?/);
  if (!m) return null;
  const v = Number(m[1]);
  if (v >= 1 && v <= 400) return v;
  return null;
}

/** 한 절에서 이벤트를 뽑는다(한 절에 2개 이상 가능: 체온 + 증상) */
function parseClause(clause, { nowMs, dayOffset, state }) {
  const original = clause;
  if (dayOffset != null) state.dayOffset = dayOffset;
  const isPmClue = /(낮잠|점심|오후)/.test(clause);
  const bareHour = isPmClue ? "pm" : state.amContext ? "am" : "auto";
  const times = findTimes(clause, { nowMs, dayOffset: state.dayOffset, bareHour });
  if (/(새벽|오전|아침)/.test(clause)) state.amContext = true;
  else if (isPmClue || /(저녁|밤)/.test(clause)) state.amContext = false;
  let rest = clause;
  for (const t of [...times].sort((a, b) => b.start - a.start)) {
    rest = rest.slice(0, t.start) + " " + rest.slice(t.end);
  }
  rest = rest.replace(/\s+/g, " ").trim();
  const events = [];
  let remaining = rest;

  // 1) 체온 — "37.8도야" "체온 36.8도였어" "열 38.5" 같은 구어체 꼬리까지 한 번에 걸는다
  const tempRe = /(?:체온\s*(?:은|는|이)?\s*)?(\d{1,2}(?:\.\d)?)\s*(?:℃|도)(?:야|였어|였음|였|예요|에요|이에요|입니다|이야|임|라고|라서|이고|까)?/;
  const tempAlt = /(?:체온|열)\s*(?:은|는|이)?\s*(\d{1,2}(?:\.\d)?)/;
  const tm = remaining.match(tempRe) || remaining.match(tempAlt);
  if (tm) {
    const v = parseFloat(tm[1]);
    if (v >= 34 && v <= 43) {
      events.push({ type: "temperature", valueC: Math.round(v * 10) / 10, ...withTime(times, nowMs) });
      remaining = remaining.replace(tm[0], " ").trim();
    }
  }

  const hasTimeFields = times.length > 0;
  const start1 = hasTimeFields ? times[0].ms : nowMs;

  // 2) 분유/모유/수유
  if (/(분유|모유|직수|수유)/.test(remaining)) {
    const isBreast = /(모유|직수)/.test(remaining) && !/분유/.test(remaining);
    if (isBreast) {
      const dm = remaining.match(/(\d{1,3})\s*분/);
      if (dm && Number(dm[1]) > 0 && Number(dm[1]) <= 240) {
        events.push({ type: "feed", method: "breast", durationMin: Number(dm[1]), ...withTime(times, nowMs) });
        state.lastType = "feed";
        return events;
      }
      events.push({ type: "feed", method: "breast", durationMin: 15, ...withTime(times, nowMs) });
      state.lastType = "feed";
      return events;
    }
    const amount = findFeedAmount(remaining);
    if (amount != null) {
      events.push({ type: "feed", method: "formula", amountMl: amount, ...withTime(times, nowMs) });
      state.lastType = "feed";
      state.lastAmount = amount;
      return events;
    }
    if (events.length === 0) state.unmatched.push({ clause: original, reason: "수유량(ml)이 없어요" });
    return events;
  }

  // 3) 이유식
  if (/이유식/.test(remaining)) {
    const am = remaining.match(/(반\s*그릇|한\s*그릇|반그릇|한그릇|\d+\s*(?:g|그램|스푼|숟가락|그릇))/);
    const amountText = am ? am[0].replace(/\s+/g, " ").trim() : null;
    let textPart = remaining
      .replace(/이유식\s*(?:을|를)?\s*(?:먹였어|먹었어|먹어|먹음|줬어|줬음|먹였|먹음|먹)?/g, " ")
      .replace(am ? am[0] : "", " ")
      .replace(/(먹였어|먹었어|먹어|먹음|줬어|줬음)/g, " ")
      .split(/\s+/)
      .filter((w) => w && !/^(어제|오늘|그제|엊그제|에|에는|에서|부터|까지|에요|요|그리고)$/.test(w))
      .join(" ");
    if (textPart.length > 20) textPart = textPart.slice(0, 20);
    const ev = { type: "food", ...withTime(times, nowMs) };
    if (amountText) ev.amountText = amountText;
    if (textPart) ev.text = textPart;
    if (!amountText && !textPart) ev.amountText = "조금";
    events.push(ev);
    state.lastType = "food";
    return events;
  }

  // 4) 수면
  if (/(낮잠|잠들|잤|잠을|수면|자러|기상|깼)/.test(remaining)) {
    let startMs = null;
    let endMs = null;
    if (times.length >= 2) {
      startMs = times[0].ms;
      endMs = times[1].ms;
      if (endMs <= startMs) {
        const plus12 = endMs + 12 * 3600 * 1000;
        endMs = plus12 > startMs && plus12 - startMs <= 12 * 3600 * 1000 ? plus12 : endMs + DAY_MS;
      }
    } else {
      const durH = remaining.match(/(\d{1,2})\s*시간\s*(?:(반)|(\d{1,2})\s*분)?/);
      const durM = remaining.match(/(\d{1,2})\s*분(?!\s*전)/);
      let durMin = null;
      if (durH) durMin = Number(durH[1]) * 60 + (durH[2] ? 30 : durH[3] ? Number(durH[3]) : 0);
      else if (durM) durMin = Number(durM[1]);
      if (durMin == null) {
        // "한 시간 반" 같은 한글 수사
        const korH = remaining.match(/(한|두|세|네)\s*시간\s*(반)?\s*(?:(\d{1,2})\s*분)?/);
        if (korH) {
          const hMap = { 한: 1, 두: 2, 세: 3, 네: 4 };
          durMin = hMap[korH[1]] * 60 + (korH[2] ? 30 : korH[3] ? Number(korH[3]) : 0);
        }
      }
      if (times.length === 1) {
        if (durMin && /까지/.test(clause)) {
          endMs = times[0].ms;
          startMs = endMs - durMin * MINUTE_MS;
        } else {
          startMs = times[0].ms;
          endMs = startMs + (durMin ?? 60) * MINUTE_MS;
        }
      } else if (durMin) {
        endMs = nowMs;
        startMs = endMs - durMin * MINUTE_MS;
      } else {
        startMs = nowMs - 60 * MINUTE_MS;
        endMs = nowMs;
      }
    }
    if (endMs > nowMs) endMs = Math.max(startMs + MINUTE_MS, nowMs); // 미래 종료 방지
    const dur = Math.round((endMs - startMs) / MINUTE_MS);
    if (dur >= 1 && dur <= 24 * 60) {
      events.push({
        type: "sleep",
        startAt: kstIsoFromPartsFromMs(startMs),
        endAt: kstIsoFromPartsFromMs(endMs),
      });
      state.lastType = "sleep";
      return events;
    }
  }

  // 5) 기저귀
  if (/(기저귀|응가|똥|대변|소변|오줌|쉬\s*(?:했|쌌|마려))/.test(remaining)) {
    let kind = "pee";
    if (/(응가|똥|대변)/.test(remaining) && /(소변|오줌|쉬)/.test(remaining)) kind = "both";
    else if (/(응가|똥|대변)/.test(remaining)) kind = "poo";
    events.push({ type: "diaper", kind, ...withTime(times, nowMs) });
    state.lastType = "diaper";
    return events;
  }

  // 6) 약
  const medNameM = remaining.match(/(비타민\s*[dD디]|해열제|타이레놀|이부프로펜|아세트아미노펜|영양제|약)/);
  if (medNameM) {
    const name = /비타민/.test(medNameM[1]) ? "비타민D" : medNameM[1];
    const verbOk = /(먹였|먹었|먹어|먹임|복용|투약|먹이|줬)/.test(remaining) || name !== "약";
    const doseM = remaining.match(/(\d+(?:\.\d+)?\s*(?:ml|mL|방울|정|포|시럽))/);
    if (verbOk || doseM) {
      const ev = { type: "medication", name, ...withTime(times, nowMs) };
      if (doseM) ev.text = doseM[0].replace(/\s+/g, "");
      events.push(ev);
      state.lastType = "medication";
      return events;
    }
  }

  // 7) 예방접종
  if (/(예방접종|백신|독감|주사\s*맞)/.test(remaining)) {
    const nm = remaining.match(/독감\s*\d?\s*차?/);
    events.push({ type: "vaccination", name: nm ? nm[0].replace(/\s+/g, " ").trim() : "예방접종", ...withTime(times, nowMs) });
    state.lastType = "vaccination";
    return events;
  }

  // 8) 첫 순간
  const firstWord = /(처음|첫|드디어)/.test(original);
  let milestoneTitle = null;
  if (/뒤집/.test(remaining)) milestoneTitle = firstWord ? "처음 뒤집기" : "뒤집기";
  else if (/웃/.test(remaining) && /(웃었|웃는|웃음|웃어|웃기)/.test(remaining)) milestoneTitle = firstWord ? "처음 웃음" : "웃음";
  else if (/(첫\s*이|이가\s*났|이\s*났|이\s*나왔)/.test(remaining) && !/(열이?\s*(?:났|나|있))/.test(remaining)) milestoneTitle = "첫 이";
  else if (/(걸음마|걸었|첫\s*걸음)/.test(remaining)) milestoneTitle = "첫 걸음";
  else if (/배밀이/.test(remaining)) milestoneTitle = "배밀이";
  else if (/박수/.test(remaining)) milestoneTitle = "첫 박수";
  else if (/(첫\s*단어|엄마라고|아빠라고)/.test(remaining)) milestoneTitle = "첫 단어";
  if (milestoneTitle) {
    const cleanText = remaining.replace(/(오늘|처음으로|처음|드디어|벌써|혼자)+/g, " ").replace(/[!?.~]+/g, "").replace(/\s+/g, " ").trim();
    const ev = { type: "milestone", title: milestoneTitle, ...withTime(times, nowMs) };
    if (cleanText.length >= 2) ev.text = cleanText.slice(0, 200);
    events.push(ev);
    state.lastType = "milestone";
    return events;
  }

  // 9) 증상
  if (/(콧물|기침|가래|설사|구토|토해|토했|토함|게워|발진|땀띠|열이\s*나|열이\s*났|열나|발열|미열|고열|보채|보챘|보챔|잘\s*안\s*먹|먹는\s*걸\s*거부)/.test(remaining)) {
    const txt = remaining.replace(/[!?.]+/g, " ").replace(/\s+/g, " ").trim();
    if (txt.length >= 2) {
      events.push({ type: "symptom", text: txt.slice(0, 200), ...withTime(times, nowMs) });
      state.lastType = "symptom";
      return events;
    }
  }

  // 10) 메모
  if (/(메모|기록해|남겨)/.test(remaining)) {
    const txt = remaining.replace(/(메모해줘|메모해|메모|기록해줘|기록해|남겨줘|남겨)/g, "").replace(/[!?.]+/g, " ").replace(/\s+/g, " ").trim();
    if (txt.length >= 2) {
      events.push({ type: "memo", text: txt.slice(0, 200), ...withTime(times, nowMs) });
      state.lastType = "memo";
      return events;
    }
  }

  // 11) 앞 절이 수유였고 이번 절이 '4시에 90' 처럼 시간+숫자만 있으면 같은 수유로 잇는다
  if (events.length === 0 && state.lastType === "feed" && times.length > 0) {
    const numOnly = remaining.replace(/^(?:에|에는|에\s*)/, "").replace(/(먹였어|먹었어|먹어|먹임|먹음|먹|줬어|줬음|줬)/g, "").trim();
    if (/^\d{1,3}\s*(?:ml|mL|밀리|미리)?$/.test(numOnly)) {
      const v = Number(numOnly.replace(/\D/g, ""));
      if (v >= 1 && v <= 400) {
        events.push({ type: "feed", method: "formula", amountMl: v, ...withTime(times, nowMs) });
        state.lastType = "feed";
        state.lastAmount = v;
        return events;
      }
    }
  }

  if (events.length === 0 && remaining.length >= 2 && !/^(에|에는|에서|부터|까지|로|으로)$/.test(remaining)) {
    state.unmatched.push({ clause: original, reason: "이 절에서 기록할 내용을 찾지 못했어요" });
  }
  return events;
}

/** 문장 전체 → log_events 인자 */
export function parseLog(text, { nowMs }) {
  const clauses = splitClauses(text);
  const state = { dayOffset: 0, lastType: null, lastAmount: null, amContext: false, unmatched: [] };
  const events = [];
  for (const clause of clauses) {
    const dayOffset = dayWordOffset(clause);
    const evs = parseClause(clause, { nowMs, dayOffset, state });
    events.push(...evs);
  }
  return { events, unmatched: state.unmatched };
}

// ---------- 의도 분류 ----------

function parseEdit(text, nowMs) {
  const action = /(지워|삭제|없던\s*걸로|취소)/.test(text) ? "delete" : "update";
  const typeList = [
    [/분유|수유|모유/, "feed"],
    [/체온/, "temperature"],
    [/기저귀/, "diaper"],
    [/이유식/, "food"],
    [/낮잠|수면/, "sleep"],
    [/약|복용|투약/, "medication"],
    [/뒤집|첫\s*순간|첫\s*이|웃/, "milestone"],
  ];
  const found = typeList.find(([re]) => re.test(text));
  const type = found ? found[1] : null;
  const lookup = {};
  if (type) lookup.type = type;
  const dOff = dayWordOffset(text);
  const times = findTimes(text, { nowMs, dayOffset: dOff ?? 0, bareHour: "am" });
  if (times.length > 0 && times[0].abs) {
    lookup.date = times[0].date;
    lookup.time = times[0].time;
  } else if (dOff != null) {
    lookup.date = addDays(kstDateStr(nowMs), dOff);
  }
  if (/(방금|아까|그|최근|마지막)/.test(text) && !lookup.time) lookup.latest = true;
  if (!type && !lookup.time && dOff == null) lookup.latest = true;

  const patch = {};
  if (action === "update") {
    // "90을 100으로" / "36.8을 37.2로" / "90에서 100으로"
    const m = text.match(/(\d+(?:\.\d+)?)\s*(?:도|℃|ml|mL|밀리|분)?\s*(?:을|를|에서|→|->)\s*(\d+(?:\.\d+)?)\s*(도|℃|ml|mL|밀리|분)?\s*(?:로|으로)/);
    if (m) {
      const to = Number(m[2]);
      const unit = m[3];
      if (type === "temperature" || unit === "도" || unit === "℃") patch.valueC = to;
      else if (type === "feed" || /ml|mL|밀리/i.test(text)) patch.amountMl = Math.round(to);
      else if (unit === "분") patch.durationMin = Math.round(to);
    } else {
      // "체온 37.2로 바꿔" (값 하나)
      const one = text.match(/(\d{1,2}\.\d|\d{2,3})\s*(?:도|℃|ml|mL)?\s*(?:로|으로)\s*(?:바꿔|고쳐|수정|해줘)?/);
      if (one) {
        const v = Number(one[1]);
        if (type === "temperature" && v >= 34 && v <= 43) patch.valueC = v;
        else if (type === "feed" && v >= 1 && v <= 400) patch.amountMl = Math.round(v);
      }
    }
  }
  return { action, eventId: undefined, lookup, ...(action === "update" && Object.keys(patch).length ? { patch } : {}) };
}

function cleanSearchQuery(text) {
  return String(text)
    .replace(/(언제였는지|언제였지|언제였어|언제야|언제지|언제인지|언제|찾아줘|찾아|검색해줘|검색|알려줘|알려|보여줘|보여|있었|있어|떴어|그때|기록|우리\s*아기|아기가|아기)/g, " ")
    .replace(/[?？.!~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

/**
 * 메시지 → 실행 계획
 * @returns {{intent: "medical"|"doctor"|"edit"|"search"|"summary"|"log"|"chat", args?: object, meta?: object}}
 */
export function parseMessage(message, { nowMs }) {
  const text = String(message ?? "").trim();
  if (!text) return { intent: "chat" };

  if (detectMedicalIntent(text)) return { intent: "medical", args: {} };

  if (
    /문진표/.test(text) ||
    (/병원/.test(text) && /(만들|정리|준비|작성|뽑아|가져|줘)/.test(text) && /(전|가는데|가기|갈|방문|내일|모레)/.test(text))
  ) {
    const days = /14\s*일|2\s*주|이주/.test(text) ? 14 : /3\s*일|사흘/.test(text) ? 3 : /5\s*일|닷새/.test(text) ? 5 : 7;
    return { intent: "doctor", args: { days } };
  }

  const editVerb = /(수정|바꿔|바꾸|고쳐|정정|지워|삭제|없던\s*걸로|취소)/.test(text);
  // "아까 8시 분유 100ml를 110ml로" 처럼 동사 없이 'A를 B로'만 말해도 수정 의도로 본다(아까·시각 같은 대상 단서가 있을 때)
  const implicitUpdate =
    !editVerb &&
    /(아까|방금|그\s|최근|마지막|\d{1,2}\s*시|\d{1,2}\s*:\s*\d{2})/.test(text) &&
    /(\d+(?:\.\d+)?)\s*(?:도|℃|ml|mL|밀리|분)?\s*(?:을|를|에서|→|->)\s*(\d+(?:\.\d+)?)\s*(?:도|℃|ml|mL|밀리|분)?\s*(?:로|으로)/.test(text) &&
    /(분유|수유|모유|체온|기저귀|이유식|낮잠|수면|약|복용|투약|뒤집|웃)/.test(text);
  if (editVerb || implicitUpdate) {
    const edit = parseEdit(text, nowMs);
    const hasTarget = edit.lookup.type || edit.lookup.time || edit.lookup.latest;
    if (hasTarget) {
      if (edit.action === "update" && !edit.patch) {
        return { intent: "chat", meta: { ask: "무엇으로 바꿀지 숫자까지 말해 주세요. 예: \"4시 분유 90을 100으로 바꿔줘\"" } };
      }
      return { intent: "edit", args: edit, meta: { preferLatest: /(방금|아까|그|최근|마지막)/.test(text) } };
    }
  }

  const looksSearch =
    /(언제(?:였|야|지|인)|찾아|검색|기억\s*나|생각\s*나)/.test(text) || /(처음|첫).*(?:언제|날|때|찾|알려)/.test(text) || /(언제|찾아줘)\s*$/.test(text);
  if (looksSearch && !/(바꿔|지워|삭제|요약|총량)/.test(text)) {
    let types;
    if (/(뒤집|웃었|웃은|첫\s*이|이가|걸음|단어|박수|배밀이|첫\s*순간)/.test(text)) types = ["milestone"];
    else if (/메모/.test(text)) types = ["memo"];
    else if (/(증상|콧물|기침)/.test(text)) types = ["symptom"];
    else if (/이유식|식단|메뉴/.test(text)) types = ["food"];
    const query = cleanSearchQuery(text) || text.slice(0, 60);
    return { intent: "search", args: { query, ...(types ? { types } : {}), limit: 5 } };
  }

  const summaryKw = /(요약|총량|총\s*합|합계|수유량|수유\s*양|먹은\s*양|먹인\s*양|먹은량|총\s*시간|몇\s*시간|얼마\s*동안|횟수|회수|얼마나|얼마|몇\s*(?:번|회|ml|mL|밀리|쌌|갔)|비교|평균|간격|패턴|통계|어땠|어때|어떻|추이|뭐\s*(?:먹|마셨|했|먹었))/;
  if (summaryKw.test(text)) {
    const isWeek = /(이번\s*주|이번주|주간|최근\s*7일|7일|일주일|한\s*주|지난\s*주|지난주|저번\s*주|전\s*주)/.test(text);
    let date;
    const dOff = dayWordOffset(text);
    if (dOff != null) date = addDays(kstDateStr(nowMs), dOff);
    else if (/(지난\s*주|지난주|저번\s*주|전\s*주)/.test(text)) date = addDays(kstDateStr(nowMs), -7);
    let compare = "auto";
    if (isWeek) {
      if (/(지난\s*주|전주|비교)/.test(text)) compare = "prev_week";
    } else if (/(어제|전날|비교)/.test(text)) {
      compare = "prev_day";
    }
    // "오늘/어제" 같은 날짜가 없어도 요약 질문이면 오늘 기준
    return { intent: "summary", args: { period: isWeek ? "week" : "day", ...(date ? { date } : {}), compare } };
  }

  const log = parseLog(text, { nowMs });
  if (log.events.length > 0) {
    return { intent: "log", args: { events: log.events }, meta: { unmatched: log.unmatched } };
  }
  return { intent: "chat", meta: { unmatched: log.unmatched } };
}
