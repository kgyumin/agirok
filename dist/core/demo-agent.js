// 데모 모드 에이전트 — 규칙 파서(demo-nlu)로 의도를 정하고, 실제 도구 5종을 그대로 실행한다.
// 키가 없거나 Gemini 호출이 실패해도 '도구 호출 배지 + 구조화 저장 + 코드 계산' 흐름이 동작한다.
import { parseMessage } from "./demo-nlu.js";
import { executeTool } from "./tools.js";
import { loadFamily } from "./store.js";
import { collectNumbers, checkNumbers, sanitizeNumbers } from "./number-guard.js";
import { buildContextNumbers } from "./prompts.js";
import { ensureMedicalNotice, MEDICAL_NOTICE, detectMedicalIntent } from "./safety.js";
import { formatDuration, formatMl, formatKoreanDate, formatMmDd } from "./time.js";

function signed(n, unit) {
  if (n === 0) return `0${unit}`;
  return `${Math.abs(n)}${unit} ${n > 0 ? "많아요" : "적어요"}`;
}

export function formatLogReply(result) {
  const lines = ["기록했어요."];
  for (const s of result.saved) {
    lines.push(`• ${s.time} ${s.label}`);
  }
  lines.push("'오늘' 화면에서 바로 확인할 수 있어요.");
  return lines.join("\n");
}

export function formatSummaryReply(result) {
  if (result.period === "week") {
    const a = result.averages;
    const t = result.temperature;
    const lines = [`최근 7일(${result.fromMmDd} ~ ${result.toMmDd}) 요약이에요.`];
    lines.push(
      `• 하루 평균 수유 ${a.feedCountPerDay}회 · ${formatMl(a.feedMlPerDay)}` +
        (result.feed.avgIntervalLabel ? ` · 평균 간격 ${result.feed.avgIntervalLabel}` : ""),
    );
    lines.push(`• 하루 평균 수면 ${a.sleepLabelPerDay} · 기저귀 ${a.diaperPerDay}회 · 이유식 ${a.foodCountPerDay}회`);
    if (t.maxC != null) {
      lines.push(`• 체온 최고 ${Number(t.maxC).toFixed(1)}℃ (${t.maxAtLabel}) · 37.5℃ 이상 ${t.feverCount}회`);
    }
    if (result.comparison) {
      const d = result.comparison.deltas;
      lines.push(`• 지난 7일(${result.comparison.prevRange}) 대비: 수유 ${signed(d.feedMl, "ml")}, 수면 ${signed(d.sleepMin, "분")}`);
    }
    return lines.join("\n");
  }
  const s = result;
  const lines = [`${s.dateLabel} 요약이에요.`];
  lines.push(
    `• 수유 ${s.feed.count}회 · ${formatMl(s.feed.totalMl)}` +
      (s.feed.avgIntervalLabel ? ` (평균 간격 ${s.feed.avgIntervalLabel})` : ""),
  );
  lines.push(
    `• 수면 ${s.sleep.totalLabel} · 기저귀 ${s.diaper.total}회 · 이유식 ${s.food.count}회` +
      (s.medication.count ? ` · 약 ${s.medication.names.join(", ")}` : ""),
  );
  if (s.temperature.latestC != null) {
    lines.push(`• 최근 체온 ${Number(s.temperature.latestC).toFixed(1)}℃ (${s.temperature.latestAt})`);
  }
  if (s.comparison) {
    const c = s.comparison;
    const basis = c.mode === "same_time" ? `어제 같은 시각(${c.cutoffTime})까지 대비` : `어제(${c.vsDateMmDd}) 대비`;
    lines.push(`• ${basis}: 수유 ${signed(c.feed.deltaMl, "ml")}, 수면 ${signed(c.sleep.deltaMin, "분")}, 기저귀 ${signed(c.diaper.deltaTotal, "회")}`);
  }
  return lines.join("\n");
}

export function formatDoctorReply(result) {
  const s = result.summary;
  const lines = [`최근 ${result.days}일(${result.rangeLabel}) 문진표를 정리했어요. '문진표' 화면에서 복사하거나 PDF로 저장할 수 있어요.`];
  if (s.tempMaxC != null) {
    lines.push(`• 체온 최고 ${Number(s.tempMaxC).toFixed(1)}℃ (${s.tempMaxLabel}) · 37.5℃ 이상 ${s.feverCount}회`);
  }
  lines.push(
    `• 하루 평균 수유 ${s.feedAvgPerDay}회 · ${formatMl(s.feedMlAvgPerDay)} · 수면 ${s.sleepAvgLabelPerDay} · 기저귀 ${s.diaperAvgPerDay}회`,
  );
  lines.push(`• 증상 메모 ${s.symptomCount}건 · 복용 약: ${s.medicationNames.length ? s.medicationNames.join(", ") : "없음"}`);
  lines.push("");
  lines.push(MEDICAL_NOTICE);
  return lines.join("\n");
}

export function formatSearchReply(result) {
  if (result.count === 0) {
    return "그 내용은 아직 기록에서 찾지 못했어요. 다른 키워드로 찾아볼까요?";
  }
  const lines = ["기록에서 찾았어요."];
  for (const r of result.results.slice(0, 3)) {
    lines.push(`• ${r.mmdd} (${r.weekday}) ${r.time} · ${r.title} — ${r.text}`);
  }
  if (result.count > 3) lines.push("더 많은 기록은 '기억' 화면에서 볼 수 있어요.");
  return lines.join("\n");
}

export function formatEditReply(result) {
  if (result.action === "delete") {
    return `삭제했어요. ${result.deleted.date.slice(5)} ${result.deleted.time} ${result.deleted.label}`;
  }
  return `수정했어요. ${result.before.time} ${result.before.label} → ${result.after.label}`;
}

const CHAT_GUIDE =
  "기록할 내용을 한 줄로 말해 주세요. 예: \"새벽에 분유 120ml 먹였어\"처럼요.\n" +
  "오늘 요약은 \"오늘 수유 총량 알려줘\", 병원 전에는 \"최근 7일 문진표 만들어줘\", 기억은 \"처음 뒤집은 날 언제야?\"라고 물어보세요.";
const CHAT_GUIDE_NO_DIGITS =
  "기록할 내용을 한 줄로 말해 주세요. 예: \"새벽에 분유 먹였어, 아침에 기저귀 갈았어\"처럼요.\n" +
  '오늘 요약은 "오늘 수유 총량 알려줘", 병원 전에는 "최근 문진표 만들어줘", 기억은 "처음 뒤집은 날 언제야?"라고 물어보세요.';

function summarizeToolResult(toolResult) {
  if (!toolResult.ok) return { ok: false, error: toolResult.error };
  return { ok: true, result: toolResult.result };
}

/**
 * 데모 모드 실행
 * @returns {Promise<object>} runAgent 와 같은 형태
 */
export async function runDemoAgent({ message, family, store, code, nowMs, mode = "demo" }) {
  const plan = parseMessage(message, { nowMs });
  const ctx = {
    store,
    code,
    nowMs,
    embedder: null,
    loadFamily: () => loadFamily(store, code, nowMs),
  };

  const toolCalls = [];
  const rawResults = [];
  let reply = "";
  let askText = null;
  const runTool = async (name, args) => {
    const t0 = Date.now();
    const res = await executeTool(name, args, ctx);
    const durationMs = Date.now() - t0;
    const call = { name, args, ok: res.ok, badge: res.badge, durationMs, changed: Boolean(res.changed) };
    if (res.ok) {
      call.resultSummary = res.result;
    } else {
      call.error = res.error;
    }
    toolCalls.push(call);
    rawResults.push(res.ok ? res.result : { error: res.error });
    return res;
  };

  let safety = { medical: false, noticeIncluded: false, notice: MEDICAL_NOTICE, reason: null };

  switch (plan.intent) {
    case "log": {
      const res = await runTool("log_events", plan.args);
      if (res.ok) reply = formatLogReply(res.result);
      else {
        const first = res.error.details?.[0];
        reply = `기록을 저장하지 못했어요. ${first ? `${first.message}` : res.error.message}`;
      }
      break;
    }
    case "summary": {
      const res = await runTool("get_summary", plan.args);
      reply = res.ok ? formatSummaryReply(res.result) : "요약을 계산하지 못했어요. 날짜를 확인해 주세요.";
      break;
    }
    case "doctor": {
      const res = await runTool("build_doctor_note", plan.args);
      reply = res.ok ? formatDoctorReply(res.result) : "문진표를 만들지 못했어요. 기간을 확인해 주세요.";
      safety = { medical: true, noticeIncluded: res.ok, notice: MEDICAL_NOTICE, reason: "doctor_note" };
      break;
    }
    case "search": {
      const res = await runTool("search_memories", plan.args);
      reply = res.ok ? formatSearchReply(res.result) : "검색하지 못했어요.";
      break;
    }
    case "edit": {
      let res = await runTool("edit_event", plan.args);
      if (!res.ok && res.error.code === "AMBIGUOUS_MATCH" && plan.meta?.preferLatest) {
        const retryArgs = { ...plan.args, lookup: { ...plan.args.lookup, latest: true } };
        res = await runTool("edit_event", retryArgs);
      }
      if (res.ok) reply = formatEditReply(res.result);
      else if (res.error.code === "AMBIGUOUS_MATCH") {
        reply = "조건에 맞는 기록이 여러 건이에요. 시간을 함께 말해 주세요. 예: \"4시 기저귀 기록 지워줘\"";
      } else if (res.error.code === "NOT_FOUND") {
        reply = "수정할 기록을 찾지 못했어요. 시간이나 종류를 확인해 주세요.";
      } else if (res.error.details?.[0]) {
        reply = `수정하지 못했어요. ${res.error.details[0].message}`;
      } else {
        reply = "수정하지 못했어요. 값을 다시 말해 주세요.";
      }
      break;
    }
    case "medical": {
      const res = await runTool("get_summary", { period: "day", compare: "none" });
      const lines = [
        "진단이나 투약 판단은 제가 할 수 없어요. 대신 최근 기록만 정리해 드릴게요.",
      ];
      if (res.ok) {
        const s = res.result;
        lines.push(`• 최근 체온 ${s.temperature.latestC != null ? `${Number(s.temperature.latestC).toFixed(1)}℃ (${s.temperature.latestAt})` : "기록 없음"}`);
        lines.push(`• 오늘 수유 ${s.feed.count}회 · ${formatMl(s.feed.totalMl)} · 기저귀 ${s.diaper.total}회`);
      }
      lines.push("병원에 보여줄 문진표가 필요하면 \"최근 문진표 만들어줘\"라고 말해 주세요.");
      lines.push("");
      lines.push(MEDICAL_NOTICE);
      reply = lines.join("\n");
      safety = { medical: true, noticeIncluded: true, notice: MEDICAL_NOTICE, reason: "medical_question" };
      break;
    }
    default: {
      if (plan.meta?.ask) {
        askText = plan.meta.ask;
        reply = plan.meta.ask;
      } else {
        reply = CHAT_GUIDE_NO_DIGITS;
      }
    }
  }

  // 숫자 가드: 도구 결과 + 컨텍스트 숫자 외의 수치는 가린다(규칙 템플릿이라 보통 위반 0)
  const allowed = collectNumbers(rawResults.filter((r) => r && !r.error));
  for (const n of buildContextNumbers(family, nowMs)) allowed.add(n);
  const g = checkNumbers(reply, allowed);
  let guard = { status: "pass", violations: [] };
  if (!g.ok) {
    guard = { status: "sanitized", violations: g.violations };
    reply = sanitizeNumbers(reply, g.violations);
  }

  // 의료 고지 보강
  if (safety.medical && !safety.noticeIncluded) {
    const fixed = ensureMedicalNotice(reply);
    reply = fixed.reply;
    safety.noticeIncluded = true;
  } else if (safety.medical) {
    safety.noticeIncluded = reply.includes("진단·처방") && /상담|문의/.test(reply);
  }

  return {
    reply,
    mode,
    modelUsed: null,
    modelFallbackUsed: false,
    toolCalls,
    guard,
    safety,
    usage: null,
    error: null,
    askText,
    intent: plan.intent,
  };
}

export { CHAT_GUIDE, detectMedicalIntent };
