// 병원 방문 전 문진표 1장 — 코드로만 계산·생성 (LLM은 결과를 요약·인용만).
import {
  kstParts,
  kstDateStr,
  kstIso,
  addDays,
  dayWindow,
  weekdayKo,
  formatDuration,
  formatMmDd,
  formatMl,
} from "./time.js";
import { eventLabel, TYPE_LABELS } from "./events.js";
import { FEVER_C } from "./summary.js";

export const MEDICAL_NOTICE =
  "진단·처방이 아닌 병원 방문 전 기록 정리 도구입니다. 증상이나 투약에 대한 판단은 의사·약사와 상담하세요.";

const byStart = (a, b) => Date.parse(a.startAt) - Date.parse(b.startAt);

/**
 * @param {object[]} events 가족 이벤트
 * @param {{days?: number, endDate?: string, nowMs: number, profile?: {nickname: string, ageMonths: number}}} opts
 */
export function buildDoctorNote(events, { days = 7, endDate, nowMs, profile = { nickname: "우리 아기", ageMonths: null } }) {
  const d = Math.max(1, Math.min(14, Number.isInteger(days) ? days : 7));
  const end = endDate ?? kstDateStr(nowMs);
  const dates = Array.from({ length: d }, (_, i) => addDays(end, i - (d - 1)));
  const fromMs = dayWindow(dates[0]).fromMs;
  const toMs = dayWindow(dates[d - 1]).toMs;

  const inRange = events
    .filter((e) => {
      const ms = Date.parse(e.startAt);
      return ms >= fromMs && ms < toMs && ms <= nowMs;
    })
    .sort(byStart);

  const dayRows = dates.map((date) => {
    const win = dayWindow(date);
    const evs = inRange.filter((e) => {
      const ms = Date.parse(e.startAt);
      return ms >= win.fromMs && ms < win.toMs;
    });
    const pick = (type) => evs.filter((e) => e.type === type);
    const fmtTime = (e) => kstParts(e.startAt).time;

    const feeds = pick("feed");
    const sleeps = pick("sleep");
    const diapers = pick("diaper");
    const temps = pick("temperature");
    const meds = pick("medication");
    const vaccs = pick("vaccination");
    const foods = pick("food");
    const milestones = pick("milestone");
    const symptoms = pick("symptom");
    const memos = pick("memo");

    const row = {
      date,
      mmdd: formatMmDd(date),
      weekday: weekdayKo(date),
      eventCount: evs.length,
      feedCount: feeds.length,
      feedMl: feeds.reduce((s, e) => s + (e.amountMl ?? 0), 0),
      feeds: feeds.map((e) => ({ time: fmtTime(e), label: eventLabel(e) })),
      foods: foods.map((e) => ({ time: fmtTime(e), label: eventLabel(e) })),
      sleeps: sleeps.map((e) => ({
        start: fmtTime(e),
        end: e.endAt ? kstParts(e.endAt).time : null,
        durationMin: e.durationMin ?? 0,
        label: `수면 ${fmtTime(e)}~${e.endAt ? kstParts(e.endAt).time : "-"} (${formatDuration(e.durationMin ?? 0)})`,
      })),
      diapers: diapers.map((e) => ({ time: fmtTime(e), label: eventLabel(e) })),
      temperatures: temps.map((e) => ({
        time: fmtTime(e),
        valueC: e.valueC,
        fever: e.valueC >= FEVER_C,
        label: `체온 ${fmtTime(e)} ${Number(e.valueC).toFixed(1)}℃${e.valueC >= FEVER_C ? " (37.5℃ 이상)" : ""}`,
      })),
      medications: meds.map((e) => ({ time: fmtTime(e), name: e.name, label: eventLabel(e) })),
      vaccinations: vaccs.map((e) => ({ time: fmtTime(e), name: e.name, label: eventLabel(e) })),
      milestones: milestones.map((e) => ({ time: fmtTime(e), title: e.title, text: e.text ?? "", label: eventLabel(e) + (e.text ? ` — ${e.text}` : "") })),
      symptoms: symptoms.map((e) => ({ time: fmtTime(e), text: e.text, label: `증상 ${fmtTime(e)} ${e.text}` })),
      memos: memos.map((e) => ({ time: fmtTime(e), text: e.text, label: `메모 ${fmtTime(e)} ${e.text}` })),
    };
    return row;
  });

  const all = inRange;
  const pickAll = (type) => all.filter((e) => e.type === type);
  const activeDays = dayRows.filter((r) => r.eventCount > 0).length;
  const divisor = activeDays > 0 ? activeDays : d;

  const feedsAll = pickAll("feed");
  const sleepsAll = pickAll("sleep");
  const diapersAll = pickAll("diaper");
  const tempsAll = pickAll("temperature");
  const medsAll = pickAll("medication");
  const vaccsAll = pickAll("vaccination");
  const foodsAll = pickAll("food");
  const milestonesAll = pickAll("milestone");
  const symptomsAll = pickAll("symptom");

  const feedCountTotal = feedsAll.length;
  const feedMlTotal = feedsAll.reduce((s, e) => s + (e.amountMl ?? 0), 0);
  const gaps = [];
  for (let i = 1; i < feedsAll.length; i += 1) {
    const g = (Date.parse(feedsAll[i].startAt) - Date.parse(feedsAll[i - 1].startAt)) / 60000;
    if (g > 0 && g <= 12 * 60) gaps.push(g);
  }
  const avgFeedIntervalMin = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null;

  const sleepTotalMin = sleepsAll.reduce((s, e) => s + (e.durationMin ?? 0), 0);
  const longestSleepMin = sleepsAll.reduce((m, e) => Math.max(m, e.durationMin ?? 0), 0);
  const napCount = sleepsAll.filter((e) => kstParts(e.startAt).hh < 19).length;

  const diaperPee = diapersAll.filter((e) => e.kind === "pee" || e.kind === "both").length;
  const diaperPoo = diapersAll.filter((e) => e.kind === "poo" || e.kind === "both").length;
  const diaperBoth = diapersAll.filter((e) => e.kind === "both").length;

  const feverEvents = tempsAll.filter((e) => e.valueC >= FEVER_C);
  const maxTempEvent = tempsAll.reduce((m, e) => (m == null || e.valueC > m.valueC ? e : m), null);

  const summary = {
    days: d,
    rangeLabel: `${formatMmDd(dates[0])} ~ ${formatMmDd(dates[d - 1])}`,
    from: dates[0],
    to: dates[d - 1],
    activeDays,
    eventCount: all.length,
    feedCountTotal,
    feedMlTotal,
    feedAvgPerDay: Math.round((feedCountTotal / divisor) * 10) / 10,
    feedMlAvgPerDay: Math.round(feedMlTotal / divisor),
    avgFeedIntervalMin,
    avgFeedIntervalLabel: avgFeedIntervalMin == null ? null : formatDuration(avgFeedIntervalMin),
    foodCountTotal: foodsAll.length,
    foodAvgPerDay: Math.round((foodsAll.length / divisor) * 10) / 10,
    sleepTotalMin,
    sleepAvgMinPerDay: Math.round(sleepTotalMin / divisor),
    sleepAvgLabelPerDay: formatDuration(Math.round(sleepTotalMin / divisor)),
    napCount,
    longestSleepMin,
    longestSleepLabel: formatDuration(longestSleepMin),
    diaperTotal: diapersAll.length,
    diaperAvgPerDay: Math.round((diapersAll.length / divisor) * 10) / 10,
    diaperPeeTotal: diaperPee,
    diaperPooTotal: diaperPoo,
    diaperBothTotal: diaperBoth,
    tempReadingCount: tempsAll.length,
    tempMaxC: maxTempEvent ? maxTempEvent.valueC : null,
    tempMaxAt: maxTempEvent ? kstIso(maxTempEvent.startAt) : null,
    tempMaxLabel: maxTempEvent
      ? `${formatMmDd(kstDateStr(maxTempEvent.startAt))} ${kstParts(maxTempEvent.startAt).time}`
      : null,
    feverThresholdC: FEVER_C,
    feverCount: feverEvents.length,
    feverReadings: feverEvents.map((e) => ({
      date: kstDateStr(e.startAt),
      mmdd: formatMmDd(kstDateStr(e.startAt)),
      time: kstParts(e.startAt).time,
      valueC: e.valueC,
    })),
    medicationNames: [...new Set(medsAll.map((e) => e.name))],
    medicationCount: medsAll.length,
    vaccinationNames: [...new Set(vaccsAll.map((e) => e.name))],
    milestones: milestonesAll.map((e) => ({
      date: kstDateStr(e.startAt),
      mmdd: formatMmDd(kstDateStr(e.startAt)),
      title: e.title,
      text: e.text ?? "",
    })),
    symptoms: symptomsAll.map((e) => ({
      date: kstDateStr(e.startAt),
      mmdd: formatMmDd(kstDateStr(e.startAt)),
      time: kstParts(e.startAt).time,
      text: e.text,
    })),
    symptomCount: symptomsAll.length,
  };

  const ageText = profile.ageMonths != null ? ` · ${profile.ageMonths}개월` : "";
  const lines = [];
  lines.push("아기록 · 병원 방문 전 기록 정리");
  lines.push(`${profile.nickname ?? "우리 아기"}${ageText} · 최근 ${d}일: ${dates[0]} ~ ${dates[d - 1]} · 기록 ${all.length}건`);
  lines.push(`기록 기준: ${kstIso(nowMs).slice(0, 16).replace("T", " ")} (KST)`);
  lines.push("");
  lines.push(`■ 요약 (최근 ${d}일 · 기록 있는 날 ${activeDays}일)`);
  lines.push(
    `· 수유: 하루 평균 ${summary.feedAvgPerDay}회 · ${formatMl(summary.feedMlAvgPerDay)} (총 ${feedCountTotal}회 · ${formatMl(feedMlTotal)})` +
      (summary.avgFeedIntervalLabel ? ` · 평균 간격 ${summary.avgFeedIntervalLabel}` : ""),
  );
  lines.push(`· 이유식: 하루 평균 ${summary.foodAvgPerDay}회 (총 ${summary.foodCountTotal}회)`);
  lines.push(
    `· 수면: 하루 평균 ${summary.sleepAvgLabelPerDay} · 낮잠 ${napCount}회 · 가장 긴 수면 ${summary.longestSleepLabel}`,
  );
  lines.push(
    `· 기저귀: 하루 평균 ${summary.diaperAvgPerDay}회 (소변 ${diaperPee}회 · 대변 ${diaperPoo}회` +
      (diaperBoth ? ` · 소변+대변 ${diaperBoth}회` : "") +
      ")",
  );
  if (tempsAll.length > 0) {
    lines.push(
      `· 체온: 최고 ${Number(summary.tempMaxC).toFixed(1)}℃ (${summary.tempMaxLabel}) · 37.5℃ 이상 ${summary.feverCount}회 · 측정 ${summary.tempReadingCount}회`,
    );
  } else {
    lines.push("· 체온: 측정 기록 없음");
  }
  lines.push(`· 약: ${summary.medicationNames.length ? summary.medicationNames.join(", ") : "기록 없음"}`);
  lines.push(`· 예방접종: ${summary.vaccinationNames.length ? summary.vaccinationNames.join(", ") : "최근 기록 없음"}`);
  lines.push(
    `· 첫 순간: ${summary.milestones.length ? summary.milestones.map((m) => `${m.title}(${m.mmdd})`).join(", ") : "최근 기록 없음"}`,
  );
  lines.push(
    `· 증상 메모: ${summary.symptomCount ? summary.symptomCount + "건 — " + summary.symptoms.map((s) => `${s.mmdd} ${s.text}`).join(" / ") : "없음"}`,
  );
  lines.push("");
  lines.push("■ 날짜별 기록");

  for (const r of dayRows) {
    lines.push(`${r.mmdd} (${r.weekday})${r.eventCount ? "" : " — 기록 없음"}`);
    if (r.feeds.length) lines.push(`  수유 ${r.feeds.map((f) => `${f.time} ${f.label.replace(/^분유|^모유/, (m) => m)}`).join(" · ")} (${r.feedCount}회 ${formatMl(r.feedMl)})`);
    if (r.foods.length) lines.push(`  이유식 ${r.foods.map((f) => `${f.time} ${f.label.replace(/^이유식 ?/, "")}`).join(" · ")}`);
    if (r.sleeps.length) lines.push(`  ${r.sleeps.map((s) => s.label).join(" · ")}`);
    if (r.diapers.length) lines.push(`  기저귀 ${r.diapers.map((x) => `${x.time} ${x.label.replace(/^기저귀\(|\)$/g, "")}`).join(" · ")}`);
    if (r.temperatures.length) lines.push(`  ${r.temperatures.map((t) => t.label).join(" · ")}`);
    if (r.medications.length) lines.push(`  ${r.medications.map((m) => `${m.time} ${m.label}`).join(" · ")}`);
    if (r.vaccinations.length) lines.push(`  ${r.vaccinations.map((v) => `${v.time} ${v.label}`).join(" · ")}`);
    if (r.milestones.length) lines.push(`  ${r.milestones.map((m) => `${m.time} ${m.label}`).join(" · ")}`);
    if (r.symptoms.length) lines.push(`  ${r.symptoms.map((s) => s.label).join(" · ")}`);
    if (r.memos.length) lines.push(`  ${r.memos.map((m) => m.label).join(" · ")}`);
  }
  lines.push("");
  lines.push(`※ ${MEDICAL_NOTICE}`);

  return {
    days: d,
    from: dates[0],
    to: dates[d - 1],
    rangeLabel: summary.rangeLabel,
    baby: { nickname: profile.nickname ?? "우리 아기", ageMonths: profile.ageMonths ?? null },
    generatedAt: kstIso(nowMs),
    summary,
    daysData: dayRows,
    timelineText: lines.join("\n"),
    notice: MEDICAL_NOTICE,
    meta: { computedBy: "code", timezone: "Asia/Seoul" },
  };
}

export { TYPE_LABELS };
