// 에이전트 루프 — 의도 → 도구 선택(Gemini function calling) → 도구 실행(스키마 검증) →
// 결과 검증(숫자 가드) → 의료 안전 고지 → 최종 답변. 실패 시 데모 모드로 폴백.
import { TOOL_DEFINITIONS, TOOL_SCHEMAS } from "./tool-schemas.js";
import { toGeminiSchema, validateSchema } from "./validate.js";
import { executeTool } from "./tools.js";
import { loadFamily } from "./store.js";
import { buildSystemInstruction, buildContextNumbers } from "./prompts.js";
import { collectNumbers, checkNumbers, sanitizeNumbers } from "./number-guard.js";
import { detectMedicalIntent, ensureMedicalNotice, hasMedicalNotice, MEDICAL_NOTICE } from "./safety.js";
import {
  runDemoAgent,
  formatLogReply,
  formatSummaryReply,
  formatDoctorReply,
  formatSearchReply,
  formatEditReply,
} from "./demo-agent.js";

export const GEMINI_TOOLS = TOOL_DEFINITIONS.map((t) => ({
  name: t.name,
  description: t.description,
  parameters: toGeminiSchema(t.schema),
}));

const REPLY_FORMATTERS = {
  log_events: formatLogReply,
  get_summary: formatSummaryReply,
  build_doctor_note: formatDoctorReply,
  search_memories: formatSearchReply,
  edit_event: formatEditReply,
};

function replyFromToolResults(toolCalls) {
  const okCalls = toolCalls.filter((c) => c.ok && c.resultSummary);
  if (okCalls.length === 0) return "";
  const last = okCalls[okCalls.length - 1];
  const fn = REPLY_FORMATTERS[last.name];
  try {
    return fn ? fn(last.resultSummary) : "기록을 정리했어요.";
  } catch {
    return "기록을 정리했어요.";
  }
}

function addUsage(total, usage) {
  if (!usage) return total;
  if (!total) return { ...usage };
  return {
    promptTokens: (total.promptTokens ?? 0) + (usage.promptTokens ?? 0),
    candidateTokens: (total.candidateTokens ?? 0) + (usage.candidateTokens ?? 0),
    totalTokens: (total.totalTokens ?? 0) + (usage.totalTokens ?? 0),
  };
}

/**
 * @param {object} p
 * @param {string} p.message 사용자 한 줄
 * @param {{role: "user"|"model", text: string}[]} [p.history] 최근 대화(최대 6개)
 * @param {object} p.family 가족 레코드
 * @param {object} p.store 저장소
 * @param {string} p.code 가족 코드
 * @param {object|null} p.llm createGeminiClient() 결과 (없으면 데모 모드)
 * @param {number} p.nowMs 현재 시각(ms)
 * @param {number} [p.maxToolRounds]
 */
export async function runAgent({ message, history = [], family, store, code, llm = null, nowMs, maxToolRounds = 4 }) {
  const liveReady = Boolean(llm && llm.info && llm.info.hasKey);
  if (!liveReady) {
    const demo = await runDemoAgent({ message, family, store, code, nowMs, mode: "demo" });
    return { ...demo, demoReason: "NO_API_KEY" };
  }

  const systemInstruction = buildSystemInstruction({ family, nowMs });
  const embedder = {
    embedDocuments: (texts) => llm.embedDocuments(texts),
    embedQuery: (text) => llm.embedQuery(text),
  };
  const ctx = {
    store,
    code,
    nowMs,
    embedder,
    loadFamily: () => loadFamily(store, code, nowMs),
  };

  const contents = [];
  for (const h of history.slice(-6)) {
    if (!h || typeof h.text !== "string" || !h.text.trim()) continue;
    contents.push({ role: h.role === "model" ? "model" : "user", parts: [{ text: h.text.slice(0, 1000) }] });
  }
  contents.push({ role: "user", parts: [{ text: message }] });

  const toolCalls = [];
  const rawResults = [];
  let candidate = "";
  let modelUsed = null;
  let modelFallbackUsed = false;
  let usage = null;
  let error = null;
  let blocked = false;

  const executeCall = async (call) => {
    const name = call.name;
    const args = call.args;
    const t0 = Date.now();
    if (!TOOL_SCHEMAS[name]) {
      const err = { code: "UNKNOWN_TOOL", message: `알 수 없는 도구입니다: ${name}` };
      toolCalls.push({ name: String(name).slice(0, 40), args, ok: false, badge: "UNKNOWN_TOOL", durationMs: Date.now() - t0, changed: false, error: err });
      rawResults.push({ error: err });
      return { ok: false, error: err };
    }
    const v = validateSchema(TOOL_SCHEMAS[name], args);
    if (!v.ok) {
      const err = { code: "INVALID_ARGS", message: "도구 인자가 스키마와 맞지 않습니다.", details: v.errors.slice(0, 12) };
      toolCalls.push({ name, args, ok: false, badge: "INVALID_ARGS", durationMs: Date.now() - t0, changed: false, error: err });
      rawResults.push({ error: err });
      return { ok: false, error: err };
    }
    const res = await executeTool(name, args, ctx);
    toolCalls.push({
      name,
      args,
      ok: res.ok,
      badge: res.badge,
      durationMs: Date.now() - t0,
      changed: Boolean(res.changed),
      ...(res.ok ? { resultSummary: res.result } : { error: res.error }),
    });
    rawResults.push(res.ok ? res.result : { error: res.error });
    return res.ok ? { ok: true, result: res.result } : { ok: false, error: res.error };
  };

  try {
    for (let round = 0; round <= maxToolRounds; round += 1) {
      const resp = await llm.generate({ systemInstruction, contents, tools: GEMINI_TOOLS });
      modelUsed = resp.model;
      modelFallbackUsed = modelFallbackUsed || Boolean(resp.fallbackUsed);
      usage = addUsage(usage, resp.usage);
      if (resp.blocked) {
        blocked = true;
        break;
      }
      if (resp.functionCalls.length > 0 && round < maxToolRounds) {
        const modelParts = resp.parts && resp.parts.length > 0
          ? resp.parts
          : resp.functionCalls.map((c) => ({ functionCall: { name: c.name, args: c.args } }));
        contents.push({ role: "model", parts: modelParts });
        const responseParts = [];
        for (const call of resp.functionCalls) {
          const r = await executeCall(call);
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: r.ok ? { ok: true, ...r.result } : { ok: false, error: r.error },
            },
          });
        }
        contents.push({ role: "user", parts: responseParts });
        continue;
      }
      if (resp.text) {
        candidate = resp.text;
        break;
      }
      break;
    }
  } catch (err) {
    error = err?.message ?? String(err);
    // AI 호출 실패 → 도구가 아직 하나도 실행되지 않았으면 데모 파서로 폴백(부작용 중복 없음)
    if (toolCalls.length === 0) {
      const fresh = await loadFamily(store, code, nowMs);
      const demo = await runDemoAgent({ message, family: fresh, store, code, nowMs, mode: "fallback-demo" });
      return { ...demo, error, modelUsed: null, demoReason: "AI_ERROR" };
    }
  }

  if (blocked) {
    candidate = "응답이 안전 정책으로 차단됐어요. 다르게 말씀해 주세요.";
  }
  if (!candidate && !blocked) {
    candidate = replyFromToolResults(toolCalls);
  }
  if (!candidate) {
    candidate = "지금은 답을 만들지 못했어요. 잠시 후 다시 한 번 말씀해 주세요.";
  }

  // ---- 숫자 가드 ----
  const allowed = collectNumbers(rawResults);
  for (const n of buildContextNumbers(family, nowMs)) allowed.add(n);
  let guard = { status: "pass", violations: [], regenerated: false };
  const g1 = checkNumbers(candidate, allowed);
  if (!g1.ok) {
    let fixed = null;
    try {
      const corrective = `[숫자 검사] 방금 답변에 도구 결과에 없는 숫자가 있습니다: ${g1.violations
        .map((v) => v.token)
        .join(", ")}. 도구 결과에 있는 숫자만 그대로 인용해 다시 작성하세요. 새로 도구를 호출하지 말고 답변만 쓰세요.`;
      const contents2 = [
        ...contents,
        { role: "model", parts: [{ text: candidate }] },
        { role: "user", parts: [{ text: corrective }] },
      ];
      const r2 = await llm.generate({ systemInstruction, contents: contents2, tools: [] });
      usage = addUsage(usage, r2.usage);
      if (r2.text) fixed = r2.text;
    } catch {
      fixed = null;
    }
    if (fixed) {
      const g2 = checkNumbers(fixed, allowed);
      if (g2.ok) {
        candidate = fixed;
        guard = { status: "regenerated", violations: g1.violations, regenerated: true };
      } else {
        candidate = sanitizeNumbers(fixed, g2.violations);
        guard = { status: "sanitized", violations: g2.violations, regenerated: true };
      }
    } else {
      candidate = sanitizeNumbers(candidate, g1.violations);
      guard = { status: "sanitized", violations: g1.violations, regenerated: false };
    }
  }

  // ---- 의료 안전 가드 ----
  const medical = detectMedicalIntent(message);
  const doctorUsed = toolCalls.some((c) => c.name === "build_doctor_note" && c.ok);
  let safety = {
    medical: medical || doctorUsed,
    noticeIncluded: hasMedicalNotice(candidate),
    notice: MEDICAL_NOTICE,
    reason: medical ? "medical_question" : doctorUsed ? "doctor_note" : null,
  };
  if (safety.medical && !safety.noticeIncluded) {
    candidate = ensureMedicalNotice(candidate).reply;
    safety.noticeIncluded = true;
  }

  return {
    reply: candidate,
    mode: "live",
    modelUsed,
    modelFallbackUsed,
    toolCalls,
    guard,
    safety,
    usage,
    error,
    intent: null,
  };
}
