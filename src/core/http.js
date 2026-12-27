// 런타임 공용 HTTP API 핸들러 (Web Standard Request/Response)
// 로컬 Node 서버(src/server/index.js)와 Cloudflare Worker(src/worker/index.js)가 같은 코드를 쓴다.
import { createGeminiClient } from "./gemini.js";
import { runAgent } from "./agent.js";
import { computeDaySummary, computeWeekSummary } from "./summary.js";
import { buildDoctorNote } from "./doctor-note.js";
import { searchMemories } from "./search.js";
import {
  loadFamily,
  ensureDemoFamily,
  createFamilyRecord,
  updateFamilyEvent,
  deleteFamilyEvent,
  eventsOnDate,
  newId,
} from "./store.js";
import { applyEventPatch, eventView, eventLabel, TYPE_LABELS } from "./events.js";
import { DEMO_CODE, DEMO_PROFILE } from "./seed.js";
import { kstDateStr, kstIso, isValidDateStr, dayWindow, formatMmDd, addDays, weekdayKo } from "./time.js";

export const SERVICE_VERSION = "0.1.0";

const CODE_RE = /^\d{4}$/;

const llmCache = new WeakMap();

function getEnv(env, key, fallback = "") {
  return (env && env[key]) || fallback;
}

function getLlm(env) {
  const apiKey = getEnv(env, "GEMINI_API_KEY");
  const forceDemo = getEnv(env, "AGIROK_MODE") === "demo";
  if (!apiKey || forceDemo) return null;
  const cacheKey = `${apiKey.length}:${getEnv(env, "AGIROK_MODEL")}:${getEnv(env, "AGIROK_FALLBACK_MODEL")}:${getEnv(env, "AGIROK_EMBED_MODEL")}`;
  let entry = llmCache.get(env);
  if (!entry || entry.cacheKey !== cacheKey) {
    entry = {
      cacheKey,
      llm: createGeminiClient({
        apiKey,
        primary: getEnv(env, "AGIROK_MODEL", "gemini-3.5-flash-lite"),
        fallback: getEnv(env, "AGIROK_FALLBACK_MODEL", "gemini-3.1-flash-lite"),
        embedModel: getEnv(env, "AGIROK_EMBED_MODEL", "gemini-embedding-001"),
      }),
    };
    llmCache.set(env, entry);
  }
  return entry.llm;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function apiError(code, message, status = 400, extra = {}) {
  return json({ ok: false, error: { code, message }, ...extra }, status);
}

async function readJson(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    return null;
  }
}

// 간단한 IP 기준 레이트 리밋(인메모리, 프로토타입 보호용): 분당 40회
const rateBuckets = new Map();
function rateLimited(key, limit = 40, windowMs = 60000) {
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || now > b.resetAt) {
    b = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, b);
  }
  b.count += 1;
  if (rateBuckets.size > 5000) rateBuckets.clear();
  return b.count > limit;
}

function sanitizeNickname(v) {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 13);
}

function familyPublic(fam) {
  const today = kstDateStr(Date.now());
  const eventDays = new Set(fam.events.map((e) => kstDateStr(e.startAt)));
  return {
    code: fam.code,
    isDemo: Boolean(fam.isDemo),
    profile: { nickname: fam.profile?.nickname ?? "우리 아기", ageMonths: fam.profile?.ageMonths ?? null },
    createdAt: fam.createdAt,
    eventCount: fam.events.length,
    dayCount: eventDays.size,
    demoSeedDate: fam.demoSeedDate ?? null,
    lastEventDate: fam.events.length ? kstDateStr(fam.events[fam.events.length - 1].startAt) : null,
    lastEventAt: fam.events.length ? fam.events[fam.events.length - 1].startAt : null,
    today,
  };
}

async function handleChat(request, ctx, code) {
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "local";
  if (rateLimited(`chat:${ip}`)) {
    return apiError("RATE_LIMITED", "요청이 너무 많아요. 잠시 후 다시 시도해 주세요.", 429);
  }
  const body = await readJson(request);
  if (body == null) return apiError("INVALID_JSON", "요청 본문이 JSON이 아닙니다.");
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message || message.length > 500) return apiError("INVALID_MESSAGE", "메시지는 1~500자여야 합니다.");
  const history = Array.isArray(body.history)
    ? body.history
        .filter((h) => h && typeof h.text === "string")
        .slice(-8)
        .map((h) => ({ role: h.role === "model" ? "model" : "user", text: h.text.slice(0, 1000) }))
    : [];

  const family = await loadFamily(ctx.store, code, ctx.nowMs);
  if (!family) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);

  try {
    const result = await runAgent({
      message,
      history,
      family,
      store: ctx.store,
      code,
      llm: ctx.llm,
      nowMs: ctx.nowMs,
    });
    const changed = result.toolCalls.some((c) => c.changed);
    return json({
      ok: true,
      reply: result.reply,
      mode: result.mode,
      modelUsed: result.modelUsed,
      modelFallbackUsed: result.modelFallbackUsed ?? false,
      toolCalls: result.toolCalls.map((c) => ({
        name: c.name,
        args: c.args,
        ok: c.ok,
        badge: c.badge,
        durationMs: c.durationMs,
        changed: Boolean(c.changed),
        errorCode: c.ok ? null : c.error?.code ?? null,
      })),
      guard: result.guard,
      safety: result.safety,
      usage: result.usage ?? null,
      changed,
      ...(result.error ? { agentError: String(result.error).slice(0, 200) } : {}),
      ...(result.demoReason ? { demoReason: result.demoReason } : {}),
      ...(result.askText ? { askText: result.askText } : {}),
    });
  } catch (err) {
    return apiError("AGENT_ERROR", "답변을 만들지 못했어요. 잠시 후 다시 시도해 주세요.", 500, {
      detail: String(err?.message ?? err).slice(0, 160),
    });
  }
}

async function handleEventsPatch(request, ctx, code, eventId) {
  const body = await readJson(request);
  if (body == null) return apiError("INVALID_JSON", "요청 본문이 JSON이 아닙니다.");
  const family = await loadFamily(ctx.store, code, ctx.nowMs);
  if (!family) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
  const existing = family.events.find((e) => e.id === eventId);
  if (!existing) return apiError("NOT_FOUND", "기록을 찾을 수 없어요.", 404);
  const normalized = applyEventPatch(existing, body.patch, { nowMs: ctx.nowMs });
  if (!normalized.ok) return apiError("INVALID_PATCH", normalized.errors[0]?.message ?? "수정 값이 규칙과 맞지 않습니다.", 400, { details: normalized.errors });
  const patch = {};
  for (const key of Object.keys(normalized.event)) {
    if (key === "type") continue;
    if (normalized.event[key] !== existing[key]) patch[key] = normalized.event[key];
  }
  for (const key of ["startAt", "note", "endAt", "method", "amountMl", "durationMin", "amountText", "text", "kind", "valueC", "name", "title"]) {
    if (!(key in normalized.event) && key in existing) patch[key] = undefined;
  }
  if (Object.keys(patch).length === 0) return json({ ok: true, event: eventView(existing), changes: [] });
  const updated = await updateFamilyEvent(ctx.store, code, eventId, patch, ctx.nowMs);
  if (!updated) return apiError("NOT_FOUND", "기록을 찾을 수 없어요.", 404);
  const changes = Object.keys(patch)
    .filter((k) => existing[k] !== updated.after[k])
    .map((k) => ({ field: k, from: existing[k] ?? null, to: updated.after[k] ?? null }));
  return json({ ok: true, event: eventView(updated.after), changes, label: eventLabel(updated.after) });
}

async function handleEventsDelete(ctx, code, eventId) {
  const family = await loadFamily(ctx.store, code, ctx.nowMs);
  if (!family) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
  const removed = await deleteFamilyEvent(ctx.store, code, eventId, ctx.nowMs);
  if (!removed) return apiError("NOT_FOUND", "기록을 찾을 수 없어요.", 404);
  return json({ ok: true, deleted: true, id: eventId });
}

async function handleMemories(ctx, code) {
  const family = await loadFamily(ctx.store, code, ctx.nowMs);
  if (!family) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
  const items = family.events
    .filter((e) => ["milestone", "memo", "symptom"].includes(e.type))
    .sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt))
    .map((e) => {
      const p = eventView(e);
      return {
        eventId: e.id,
        type: e.type,
        typeLabel: TYPE_LABELS[e.type],
        date: p.date,
        mmdd: formatMmDd(p.date),
        weekday: weekdayKo(p.date),
        time: p.time,
        title: e.title ?? e.name ?? (e.type === "symptom" ? "증상 메모" : "메모"),
        text: [e.text, e.note].filter(Boolean).join(" — "),
        label: p.label,
      };
    });
  const milestones = items.filter((i) => i.type === "milestone");
  const memos = items.filter((i) => i.type !== "milestone");
  return json({ ok: true, total: items.length, milestoneCount: milestones.length, milestones, items });
}

/**
 * API 진입점
 * @param {Request} request
 * @param {{store: object, env?: object, now?: () => number, llm?: object}} opts
 */
export async function handleApi(request, opts) {
  const { store, env = {}, now = () => Date.now(), llm = undefined } = opts;
  const nowMs = now();
  const ctx = { store, env, nowMs, llm: llm !== undefined ? llm : getLlm(env) };
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/health" && method === "GET") {
    const live = Boolean(ctx.llm && ctx.llm.info?.hasKey);
    return json({
      ok: true,
      service: "agirok",
      version: SERVICE_VERSION,
      mode: live ? "live" : "demo",
      staticDemo: getEnv(env, "AGIROK_STATIC_DEMO") === "1",
      model: ctx.llm?.info?.primary ?? null,
      fallbackModel: ctx.llm?.info?.fallback ?? null,
      embeddings: live,
      demoCode: DEMO_CODE,
      today: kstDateStr(nowMs),
      now: kstIso(nowMs),
    });
  }

  if (path === "/api/family" && method === "POST") {
    const body = await readJson(request);
    if (body == null) return apiError("INVALID_JSON", "요청 본문이 JSON이 아닙니다.");
    let code = typeof body.code === "string" ? body.code.trim() : body.code == null ? null : String(body.code).trim();
    if (code != null && !CODE_RE.test(code)) return apiError("INVALID_CODE", "가족 코드는 숫자 4자리예요.");

    if (code === DEMO_CODE) {
      const fam = await ensureDemoFamily(store, nowMs);
      return json({ ok: true, created: false, demo: true, family: familyPublic(fam) });
    }
    if (code) {
      const existing = await loadFamily(store, code, nowMs);
      if (existing) return json({ ok: true, created: false, demo: Boolean(existing.isDemo), family: familyPublic(existing) });
    }
    const nickname = sanitizeNickname(body.nickname) || "우리 아기";
    if (nickname.length > 12) return apiError("INVALID_NICKNAME", "아기 이름은 12자 이하여야 합니다.");
    let ageMonths = body.ageMonths;
    if (ageMonths != null && ageMonths !== "") {
      ageMonths = Number(ageMonths);
      if (!Number.isInteger(ageMonths) || ageMonths < 0 || ageMonths > 60) {
        return apiError("INVALID_AGE", "개월 수는 0~60 사이 정수로 입력해 주세요.");
      }
    } else {
      ageMonths = null;
    }
    if (!code) {
      for (let i = 0; i < 30; i += 1) {
        const cand = String(1000 + Math.floor(Math.random() * 9000));
        // eslint-disable-next-line no-await-in-loop
        if (!(await store.getFamily(cand))) {
          code = cand;
          break;
        }
      }
      if (!code) return apiError("CODE_GENERATE_FAILED", "가족 코드를 만들지 못했어요. 다시 시도해 주세요.", 500);
    }
    const fam = createFamilyRecord(code, { nickname, ageMonths }, nowMs);
    await store.putFamily(code, fam);
    return json({ ok: true, created: true, demo: false, family: familyPublic(fam) }, 201);
  }

  const m = path.match(/^\/api\/family\/(\d{4})(?:\/(.*))?$/);
  if (!m) return apiError("NOT_FOUND", "요청한 주소를 찾을 수 없어요.", 404);
  const code = m[1];
  const rest = m[2] ?? "";

  if (rest === "" && method === "GET") {
    const fam = await loadFamily(store, code, nowMs);
    if (!fam) return apiError("FAMILY_NOT_FOUND", "그 가족 코드로는 기록을 찾지 못했어요.", 404);
    return json({ ok: true, family: familyPublic(fam) });
  }
  if (rest === "chat" && method === "POST") return handleChat(request, ctx, code);

  if (rest === "summary" && method === "GET") {
    const fam = await loadFamily(store, code, nowMs);
    if (!fam) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
    const today = kstDateStr(nowMs);
    let date = url.searchParams.get("date") || today;
    if (!isValidDateStr(date)) return apiError("INVALID_DATE", "날짜는 YYYY-MM-DD 형식이어야 합니다.");
    if (date > today) date = today;
    const day = computeDaySummary(fam.events, { date, nowMs, compare: "auto" });
    const week = computeWeekSummary(fam.events, { endDate: date, nowMs, compare: "auto" });
    const profile = { nickname: fam.profile?.nickname ?? "우리 아기", ageMonths: fam.profile?.ageMonths ?? null };
    return json({ ok: true, today, date, profile, isDemo: Boolean(fam.isDemo), day, week });
  }

  if (rest === "events" && method === "GET") {
    const fam = await loadFamily(store, code, nowMs);
    if (!fam) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
    const today = kstDateStr(nowMs);
    const date = url.searchParams.get("date") || today;
    if (!isValidDateStr(date)) return apiError("INVALID_DATE", "날짜는 YYYY-MM-DD 형식이어야 합니다.");
    const evs = eventsOnDate(fam.events, date).map(eventView);
    return json({ ok: true, date, count: evs.length, events: evs });
  }

  const evMatch = rest.match(/^events\/([A-Za-z0-9_-]{3,40})$/);
  if (evMatch) {
    if (method === "PATCH") return handleEventsPatch(request, ctx, code, evMatch[1]);
    if (method === "DELETE") return handleEventsDelete(ctx, code, evMatch[1]);
  }

  if (rest === "doctor-note" && method === "GET") {
    const fam = await loadFamily(store, code, nowMs);
    if (!fam) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
    const today = kstDateStr(nowMs);
    let days = Number(url.searchParams.get("days") || 7);
    if (!Number.isInteger(days) || days < 1 || days > 14) days = 7;
    let date = url.searchParams.get("date") || today;
    if (!isValidDateStr(date) || date > today) date = today;
    const note = buildDoctorNote(fam.events, {
      days,
      endDate: date,
      nowMs,
      profile: { nickname: fam.profile?.nickname ?? "우리 아기", ageMonths: fam.profile?.ageMonths ?? null },
    });
    return json({ ok: true, note });
  }

  if (rest === "search" && method === "GET") {
    const fam = await loadFamily(store, code, nowMs);
    if (!fam) return apiError("FAMILY_NOT_FOUND", "가족 코드를 찾을 수 없어요.", 404);
    const q = (url.searchParams.get("q") || "").trim().slice(0, 60);
    if (!q) return apiError("INVALID_QUERY", "검색어를 입력해 주세요.");
    const typesParam = url.searchParams.get("types");
    const types = typesParam ? typesParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
    let limit = Number(url.searchParams.get("limit") || 5);
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) limit = 5;
    const embedder = ctx.llm && ctx.llm.info?.hasKey
      ? { embedDocuments: (t) => ctx.llm.embedDocuments(t), embedQuery: (t) => ctx.llm.embedQuery(t) }
      : null;
    const res = await searchMemories(fam.events, { query: q, types, limit, embedder });
    if (res.newEmbeddings.length > 0) {
      const map = new Map(res.newEmbeddings.map((x) => [x.id, x.embedding]));
      const fresh = await store.getFamily(code);
      if (fresh) {
        for (const e of fresh.events) if (map.has(e.id)) e.embedding = map.get(e.id);
        await store.putFamily(code, fresh);
      }
    }
    const { newEmbeddings, ...publicRes } = res;
    return json({ ok: true, ...publicRes, searchMode: res.mode === "hybrid" ? "하이브리드(BM25+임베딩)" : "키워드(BM25)" });
  }

  if (rest === "memories" && method === "GET") return handleMemories(ctx, code);

  return apiError("NOT_FOUND", "요청한 주소를 찾을 수 없어요.", 404);
}

export { DEMO_PROFILE, addDays, dayWindow, newId };
