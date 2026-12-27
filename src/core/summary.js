// 집계·요약 — 모든 숫자는 이 파일(JS 코드)에서만 계산한다. LLM은 결과값을 인용만 한다.
import {
  kstParts,
  kstDateStr,
  kstIso,
  addDays,
  dayWindow,
  weekdayKo,
  formatDuration,
  formatKoreanDate,
  formatMmDd,
  timeStrToMinutes,
} from "./time.js";

export const FEVER_C = 37.5;

const byStart = (a, b) => Date.parse(a.startAt) - Date.parse(b.startAt);

function eventsInWindow(events, fromMs, toMs, nowMs) {
  return events
    .filter((e) => {
      const ms = Date.parse(e.startAt);
      return ms >= fromMs && ms < toMs && ms <= nowMs;
    })
    .sort(byStart);
}

function avgIntervalMin(feeds) {
  if (feeds.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < feeds.length; i += 1) {
    const gap = (Date.parse(feeds[i].startAt) - Date.parse(feeds[i - 1].startAt)) / 60000;
    if (gap > 0 && gap <= 12 * 60) gaps.push(gap); // 12시간 넘는 공백은 누락으로 본다
  }
  if (gaps.length === 0) return null;
  return Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
}

/** 하루 이벤트에서 지표만 계산 */
function metricsOf(dayEvents) {
  const feeds = dayEvents.filter((e) => e.type === "feed");
  const sleeps = dayEvents.filter((e) => e.type === "sleep");
  const diapers = dayEvents.filter((e) => e.type === "diaper");
  const temps = dayEvents.filter((e) => e.type === "temperature");
  const meds = dayEvents.filter((e) => e.type === "medication");
  const foods = dayEvents.filter((e) => e.type === "food");
  const milestones = dayEvents.filter((e) => e.type === "milestone");
  const symptoms = dayEvents.filter((e) => e.type === "symptom");
  const memos = dayEvents.filter((e) => e.type === "memo");

  const totalMl = feeds.reduce((sum, e) => sum + (e.amountMl ?? 0), 0);
  const intervals = avgIntervalMin(feeds);
  const sleepMin = sleeps.reduce((sum, e) => sum + (e.durationMin ?? 0), 0);
  const longestSleep = sleeps.reduce((m, e) => Math.max(m, e.durationMin ?? 0), 0);
  const napSleeps = sleeps.filter((e) => kstParts(e.startAt).hh < 19);
  const nightSleeps = sleeps.filter((e) => kstParts(e.startAt).hh >= 19);
  const latestTemp = temps.length ? temps[temps.length - 1] : null;
  const maxTemp = temps.length ? temps.reduce((m, e) => Math.max(m, e.valueC), -Infinity) : null;

  return {
    feed: {
      count: feeds.length,
      totalMl,
      formulaCount: feeds.filter((e) => (e.method ?? "formula") === "formula").length,
      breastCount: feeds.filter((e) => e.method === "breast").length,
      avgMlPerFeed: feeds.length ? Math.round(totalMl / feeds.length) : 0,
      avgIntervalMin: intervals,
      avgIntervalLabel: intervals == null ? null : formatDuration(intervals),
      firstAt: feeds.length ? kstParts(feeds[0].startAt).time : null,
      lastAt: feeds.length ? kstParts(feeds[feeds.length - 1].startAt).time : null,
    },
    food: {
      count: foods.length,
      items: foods.map((e) => [e.amountText, e.text].filter(Boolean).join(" ")).filter(Boolean),
    },
    sleep: {
      count: sleeps.length,
      totalMin: sleepMin,
      totalLabel: formatDuration(sleepMin),
      longestMin: longestSleep,
      longestLabel: formatDuration(longestSleep),
      napCount: napSleeps.length,
      nightCount: nightSleeps.length,
      items: sleeps.map((e) => ({
        start: kstParts(e.startAt).time,
        end: e.endAt ? kstParts(e.endAt).time : null,
        durationMin: e.durationMin ?? 0,
      })),
    },
    diaper: {
      total: diapers.length,
      pee: diapers.filter((e) => e.kind === "pee").length,
      poo: diapers.filter((e) => e.kind === "poo").length,
      both: diapers.filter((e) => e.kind === "both").length,
    },
    temperature: {
      count: temps.length,
      latestC: latestTemp ? latestTemp.valueC : null,
      latestAt: latestTemp ? kstParts(latestTemp.startAt).time : null,
      maxC: maxTemp,
      feverCount: temps.filter((e) => e.valueC >= FEVER_C).length,
      readings: temps.map((e) => ({ time: kstParts(e.startAt).time, valueC: e.valueC })),
    },
    medication: {
      count: meds.length,
      names: [...new Set(meds.map((e) => e.name))],
    },
    milestone: {
      count: milestones.length,
      items: milestones.map((e) => ({ title: e.title, text: e.text ?? "", time: kstParts(e.startAt).time })),
    },
    symptom: {
      count: symptoms.length,
      items: symptoms.map((e) => ({ text: e.text, time: kstParts(e.startAt).time })),
    },
    memo: {
      count: memos.length,
    },
  };
}

/**
 * 일간 요약.
 * @param {object[]} events 가족 이벤트 배열
 * @param {{date: string, nowMs: number, compare?: "auto"|"prev_day"|"none"}} opts
 */
export function computeDaySummary(events, { date, nowMs, compare = "auto" }) {
  const today = kstDateStr(nowMs);
  const win = dayWindow(date);
  const dayEvents = eventsInWindow(events, win.fromMs, win.toMs, nowMs);
  const m = metricsOf(dayEvents);
  const isToday = date === today;
  const nowParts = kstParts(nowMs);

  let comparison = null;
  const wantCompare = compare !== "none";
  if (wantCompare) {
    const prevDate = addDays(date, -1);
    const prevWin = dayWindow(prevDate);
    let prevEvents = eventsInWindow(events, prevWin.fromMs, prevWin.toMs, nowMs);
    let mode = "full_day";
    let cutoffTime = null;
    if (isToday) {
      // 오늘이면 '어제 같은 시각까지'와 비교(공정한 비교)
      mode = "same_time";
      cutoffTime = nowParts.time;
      const cutoffMin = nowParts.hh * 60 + nowParts.mm;
      prevEvents = prevEvents.filter((e) => timeStrToMinutes(kstParts(e.startAt).time) < cutoffMin);
    } else if (date > today) {
      prevEvents = [];
    }
    const pm = metricsOf(prevEvents);
    comparison = {
      vsDate: prevDate,
      vsDateLabel: formatKoreanDate(prevDate),
      vsDateMmDd: formatMmDd(prevDate),
      mode,
      cutoffTime,
      prev: {
        feedMl: pm.feed.totalMl,
        feedCount: pm.feed.count,
        sleepMin: pm.sleep.totalMin,
        diaperTotal: pm.diaper.total,
      },
      feed: {
        todayMl: m.feed.totalMl,
        prevMl: pm.feed.totalMl,
        deltaMl: m.feed.totalMl - pm.feed.totalMl,
        todayCount: m.feed.count,
        prevCount: pm.feed.count,
        deltaCount: m.feed.count - pm.feed.count,
      },
      sleep: {
        todayMin: m.sleep.totalMin,
        prevMin: pm.sleep.totalMin,
        deltaMin: m.sleep.totalMin - pm.sleep.totalMin,
        deltaLabel: formatSignedDuration(m.sleep.totalMin - pm.sleep.totalMin),
      },
      diaper: {
        todayTotal: m.diaper.total,
        prevTotal: pm.diaper.total,
        deltaTotal: m.diaper.total - pm.diaper.total,
      },
    };
  }

  return {
    period: "day",
    date,
    dateLabel: formatKoreanDate(date),
    weekday: weekdayKo(date),
    isToday,
    eventCount: dayEvents.length,
    ...m,
    comparison,
    meta: {
      computedBy: "code",
      timezone: "Asia/Seoul",
      generatedAt: kstIso(nowMs),
      nowTime: nowParts.time,
    },
    events: dayEvents.map((e) => ({
      id: e.id,
      type: e.type,
      time: kstParts(e.startAt).time,
      startAt: e.startAt,
      endAt: e.endAt ?? null,
      durationMin: e.durationMin ?? null,
      amountMl: e.amountMl ?? null,
      valueC: e.valueC ?? null,
      kind: e.kind ?? null,
      method: e.method ?? null,
      name: e.name ?? null,
      title: e.title ?? null,
      text: e.text ?? null,
      amountText: e.amountText ?? null,
      note: e.note ?? null,
      origin: e.origin ?? "chat",
    })),
  };
}

export function formatSignedDuration(min) {
  if (min === 0) return "0분";
  const sign = min > 0 ? "+" : "-";
  return `${sign}${formatDuration(min)}`;
}

export function formatSignedNumber(n, unit = "") {
  if (n === 0) return `0${unit}`;
  return `${n > 0 ? "+" : "-"}${Math.abs(n)}${unit}`;
}

/**
 * 주간 요약 (endDate 포함 최근 7일)
 * @param {{endDate: string, nowMs: number, compare?: "auto"|"prev_week"|"none"}} opts
 */
export function computeWeekSummary(events, { endDate, nowMs, compare = "auto" }) {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(endDate, i - 6));
  const rangeStartMs = dayWindow(dates[0]).fromMs;
  const rangeEndMs = dayWindow(dates[6]).toMs;

  const days = dates.map((d) => {
    const win = dayWindow(d);
    const dayEvents = eventsInWindow(events, win.fromMs, win.toMs, nowMs);
    const m = metricsOf(dayEvents);
    return {
      date: d,
      mmdd: formatMmDd(d),
      weekday: weekdayKo(d),
      eventCount: dayEvents.length,
      feedCount: m.feed.count,
      feedMl: m.feed.totalMl,
      foodCount: m.food.count,
      sleepMin: m.sleep.totalMin,
      napCount: m.sleep.napCount,
      diaperTotal: m.diaper.total,
      maxTempC: m.temperature.maxC,
    };
  });

  const inRange = eventsInWindow(events, rangeStartMs, rangeEndMs, nowMs);
  const totals = {
    eventCount: inRange.length,
    feedCount: days.reduce((s, d) => s + d.feedCount, 0),
    feedMl: days.reduce((s, d) => s + d.feedMl, 0),
    foodCount: days.reduce((s, d) => s + d.foodCount, 0),
    sleepMin: days.reduce((s, d) => s + d.sleepMin, 0),
    diaperTotal: days.reduce((s, d) => s + d.diaperTotal, 0),
  };
  const daysWithData = days.filter((d) => d.eventCount > 0).length;
  const divisor = daysWithData > 0 ? daysWithData : 7;
  const averages = {
    daysWithData,
    feedCountPerDay: Math.round((totals.feedCount / divisor) * 10) / 10,
    feedMlPerDay: Math.round(totals.feedMl / divisor),
    foodCountPerDay: Math.round((totals.foodCount / divisor) * 10) / 10,
    sleepMinPerDay: Math.round(totals.sleepMin / divisor),
    sleepLabelPerDay: formatDuration(Math.round(totals.sleepMin / divisor)),
    diaperPerDay: Math.round((totals.diaperTotal / divisor) * 10) / 10,
  };

  const feedsInRange = inRange.filter((e) => e.type === "feed");
  const interval = avgIntervalMin(feedsInRange);
  const tempsInRange = inRange.filter((e) => e.type === "temperature");
  const maxTempEvent = tempsInRange.reduce((m, e) => (m == null || e.valueC > m.valueC ? e : m), null);
  const feverEvents = tempsInRange.filter((e) => e.valueC >= FEVER_C);
  const milestones = inRange
    .filter((e) => e.type === "milestone")
    .map((e) => ({ date: kstDateStr(e.startAt), mmdd: formatMmDd(kstDateStr(e.startAt)), title: e.title, text: e.text ?? "" }));

  const result = {
    period: "week",
    daysCount: days.length,
    from: dates[0],
    to: dates[6],
    fromMmDd: formatMmDd(dates[0]),
    toMmDd: formatMmDd(dates[6]),
    label: `${formatMmDd(dates[0])} ~ ${formatMmDd(dates[6])}`,
    days,
    totals,
    averages,
    feed: {
      avgIntervalMin: interval,
      avgIntervalLabel: interval == null ? null : formatDuration(interval),
    },
    temperature: {
      readingCount: tempsInRange.length,
      maxC: maxTempEvent ? maxTempEvent.valueC : null,
      maxAt: maxTempEvent ? kstIso(maxTempEvent.startAt) : null,
      maxAtLabel: maxTempEvent
        ? `${formatMmDd(kstDateStr(maxTempEvent.startAt))} ${kstParts(maxTempEvent.startAt).time}`
        : null,
      feverCount: feverEvents.length,
      feverThresholdC: FEVER_C,
    },
    milestoneCount: milestones.length,
    milestones,
    comparison: null,
    meta: {
      computedBy: "code",
      timezone: "Asia/Seoul",
      generatedAt: kstIso(nowMs),
    },
  };

  if (compare !== "none") {
    const prevDates = dates.map((d) => addDays(d, -7));
    const prevDays = prevDates.map((d) => {
      const win = dayWindow(d);
      const m = metricsOf(eventsInWindow(events, win.fromMs, win.toMs, nowMs));
      return { feedMl: m.feed.totalMl, sleepMin: m.sleep.totalMin, diaperTotal: m.diaper.total, eventCount: m.eventCount };
    });
    const prevTotals = {
      feedMl: prevDays.reduce((s, d) => s + d.feedMl, 0),
      sleepMin: prevDays.reduce((s, d) => s + d.sleepMin, 0),
      diaperTotal: prevDays.reduce((s, d) => s + d.diaperTotal, 0),
    };
    result.comparison = {
      prevRange: `${formatMmDd(prevDates[0])} ~ ${formatMmDd(prevDates[6])}`,
      prev: prevTotals,
      deltas: {
        feedMl: totals.feedMl - prevTotals.feedMl,
        sleepMin: totals.sleepMin - prevTotals.sleepMin,
        diaperTotal: totals.diaperTotal - prevTotals.diaperTotal,
      },
    };
  }

  return result;
}
