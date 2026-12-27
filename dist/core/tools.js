// 도구 5종 실행기 — 스키마 검증 → 화이트리스트 정규화 → 저장소/계산 → 결과·배지 반환
import { validateSchema } from "./validate.js";
import { TOOL_SCHEMAS } from "./tool-schemas.js";
import {
  normalizeEvent,
  applyEventPatch,
  eventView,
  eventLabel,
  TYPE_LABELS,
  TYPE_FIELDS,
  PATCH_COMMON_FIELDS,
} from "./events.js";
import { computeDaySummary, computeWeekSummary } from "./summary.js";
import { buildDoctorNote } from "./doctor-note.js";
import { searchMemories } from "./search.js";
import { addFamilyEvents, updateFamilyEvent, deleteFamilyEvent } from "./store.js";
import {
  kstDateStr,
  kstIso,
  isValidDateStr,
  isValidTimeStr,
  minuteDiffOfDay,
  dayWindow,
  formatKoreanDate,
} from "./time.js";

function fail(code, message, details) {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) }, badge: `${code}`, changed: false };
}

function ok(result, badge, changed) {
  return { ok: true, result, badge, changed };
}

function resolveDate(dateArg, nowMs, fieldName = "date") {
  if (dateArg == null) return { ok: true, date: kstDateStr(nowMs) };
  if (!isValidDateStr(dateArg)) return { ok: false, error: `${fieldName}는 YYYY-MM-DD 형식이어야 합니다.` };
  if (dateArg > kstDateStr(nowMs)) return { ok: false, error: "미래 날짜는 조회할 수 없습니다." };
  return { ok: true, date: dateArg };
}

export async function executeTool(name, args, ctx) {
  const schema = TOOL_SCHEMAS[name];
  if (!schema) return fail("UNKNOWN_TOOL", `알 수 없는 도구입니다: ${name}`);
  const v = validateSchema(schema, args);
  if (!v.ok) {
    return fail(
      "INVALID_ARGS",
      "도구 인자가 스키마와 맞지 않습니다. 필드를 고쳐 다시 호출하세요.",
      v.errors.slice(0, 12),
    );
  }
  const fam = await ctx.loadFamily();
  if (!fam) return fail("FAMILY_NOT_FOUND", "가족 기록을 찾을 수 없습니다.");

  switch (name) {
    case "log_events":
      return execLogEvents(args, ctx, fam);
    case "get_summary":
      return execGetSummary(args, ctx, fam);
    case "build_doctor_note":
      return execDoctorNote(args, ctx, fam);
    case "search_memories":
      return execSearchMemories(args, ctx, fam);
    case "edit_event":
      return execEditEvent(args, ctx, fam);
    default:
      return fail("UNKNOWN_TOOL", `알 수 없는 도구입니다: ${name}`);
  }
}

async function execLogEvents(args, ctx, fam) {
  const normalized = [];
  const errors = [];
  args.events.forEach((raw, i) => {
    const n = normalizeEvent(raw, { nowMs: ctx.nowMs, index: i });
    if (n.ok) normalized.push(n.event);
    else errors.push(...n.errors);
  });
  if (errors.length > 0) {
    return fail("INVALID_EVENTS", `${errors.length}개 필드가 규칙과 맞지 않아 저장하지 않았습니다. 오류 내용을 보고 인자를 고쳐 다시 호출하세요.`, errors);
  }
  const added = await addFamilyEvents(ctx.store, ctx.code, normalized, ctx.nowMs, "chat");
  const views = added.map(eventView);
  const count = views.length;
  return ok(
    {
      ok: true,
      count,
      saved: added.map((e, i) => {
        const v = views[i];
        const out = { id: v.id, type: v.type, typeLabel: v.typeLabel, date: v.date, time: v.time, label: v.label, endTime: v.endTime ?? null };
        for (const key of ["amountMl", "valueC", "kind", "method", "text", "title", "amountText", "name", "durationMin", "note"]) {
          if (e[key] !== undefined) out[key] = e[key];
        }
        return out;
      }),
      message: `${count}건을 저장했습니다.`,
      meta: { savedBy: "code", timezone: "Asia/Seoul" },
    },
    `기록 ${count}건 저장`,
    true,
  );
}

async function execGetSummary(args, ctx, fam) {
  const dateRes = resolveDate(args.date, ctx.nowMs);
  if (!dateRes.ok) return fail("INVALID_DATE", dateRes.error);
  const date = dateRes.date;
  const period = args.period;
  const compare = args.compare ?? "auto";
  if (period === "day") {
    const summary = computeDaySummary(fam.events, { date, nowMs: ctx.nowMs, compare: compare === "prev_week" ? "prev_day" : compare });
    const badge = date === kstDateStr(ctx.nowMs) ? "오늘 요약 계산" : `${formatKoreanDate(date)} 요약 계산`;
    return ok(summary, badge, false);
  }
  const week = computeWeekSummary(fam.events, { endDate: date, nowMs: ctx.nowMs, compare: compare === "prev_day" ? "prev_week" : compare });
  return ok(week, "주간 요약 계산", false);
}

async function execDoctorNote(args, ctx, fam) {
  const days = args.days ?? 7;
  const dateRes = resolveDate(args.endDate, ctx.nowMs, "endDate");
  if (!dateRes.ok) return fail("INVALID_DATE", dateRes.error);
  const note = buildDoctorNote(fam.events, {
    days,
    endDate: dateRes.date,
    nowMs: ctx.nowMs,
    profile: fam.profile ?? { nickname: "우리 아기", ageMonths: null },
  });
  return ok({ ok: true, ...note }, `최근 ${note.days}일 문진표 생성`, false);
}

async function execSearchMemories(args, ctx, fam) {
  let events = fam.events;
  if (args.from != null || args.to != null) {
    if (args.from != null && !isValidDateStr(args.from)) return fail("INVALID_ARGS", "from은 YYYY-MM-DD 형식이어야 합니다.");
    if (args.to != null && !isValidDateStr(args.to)) return fail("INVALID_ARGS", "to는 YYYY-MM-DD 형식이어야 합니다.");
    events = events.filter((e) => {
      const d = kstDateStr(e.startAt);
      if (args.from != null && d < args.from) return false;
      if (args.to != null && d > args.to) return false;
      return true;
    });
  }
  const res = await searchMemories(events, {
    query: args.query,
    types: args.types,
    limit: args.limit ?? 5,
    embedder: ctx.embedder ?? null,
  });
  // 새로 계산한 임베딩은 이벤트에 캐시해 다음 검색을 빠르게
  if (res.newEmbeddings.length > 0) {
    const map = new Map(res.newEmbeddings.map((x) => [x.id, x.embedding]));
    const fresh = await ctx.store.getFamily(ctx.code);
    if (fresh) {
      for (const e of fresh.events) {
        if (map.has(e.id)) e.embedding = map.get(e.id);
      }
      await ctx.store.putFamily(ctx.code, fresh);
    }
  }
  const { newEmbeddings, ...publicRes } = res;
  return ok(
    {
      ok: true,
      ...publicRes,
      searchMode: res.mode === "hybrid" ? "하이브리드(BM25+임베딩)" : "키워드(BM25)",
      message: res.count > 0 ? `${res.count}건을 찾았습니다.` : "검색 결과가 없습니다.",
      meta: { computedBy: "code", timezone: "Asia/Seoul" },
    },
    res.count > 0 ? `기억 ${res.count}건 찾음` : "기억 검색 · 결과 없음",
    false,
  );
}

function findEventByIdOrLookup(args, fam, ctx) {
  const { action, eventId, lookup, patch } = args;
  let target = null;
  if (typeof eventId === "string" && eventId.length > 0) {
    target = fam.events.find((e) => e.id === eventId) ?? null;
    if (!target) {
      return { ok: false, error: { code: "NOT_FOUND", message: `eventId ${eventId} 기록을 찾을 수 없습니다. 최근 기록 목록의 id를 확인하세요.` } };
    }
  } else if (lookup && typeof lookup === "object") {
    const dateRes = resolveDate(lookup.date, ctx.nowMs);
    if (!dateRes.ok) return { ok: false, error: { code: "INVALID_DATE", message: dateRes.error } };
    if (lookup.time != null && !isValidTimeStr(lookup.time)) {
      return { ok: false, error: { code: "INVALID_ARGS", message: "lookup.time은 HH:mm 형식이어야 합니다." } };
    }
    const win = dayWindow(dateRes.date);
    const within = lookup.withinMinutes ?? 15;
    let cands = fam.events.filter((e) => {
      const ms = Date.parse(e.startAt);
      if (ms < win.fromMs || ms >= win.toMs) return false;
      if (lookup.type && e.type !== lookup.type) return false;
      if (lookup.time && minuteDiffOfDay(lookup.time, e.startAt) > within) return false;
      return true;
    });
    cands.sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt));
    if (cands.length === 0) {
      return {
        ok: false,
        error: {
          code: "NOT_FOUND",
          message: `${dateRes.date}${lookup.time ? " " + lookup.time : ""} 조건에 맞는 ${lookup.type ? TYPE_LABELS[lookup.type] : "기록"}이 없습니다.`,
        },
      };
    }
    if (cands.length > 1 && !lookup.latest) {
      return {
        ok: false,
        error: {
          code: "AMBIGUOUS_MATCH",
          message: `조건에 맞는 기록이 ${cands.length}건 있습니다. eventId로 다시 호출하거나 lookup.latest=true 를 쓰세요.`,
          candidates: cands.slice(0, 6).map((e) => ({
            eventId: e.id,
            type: e.type,
            typeLabel: TYPE_LABELS[e.type],
            date: kstDateStr(e.startAt),
            time: eventView(e).time,
            label: eventLabel(e),
          })),
        },
      };
    }
    target = cands[0];
  } else {
    return { ok: false, error: { code: "INVALID_ARGS", message: "eventId 또는 lookup 이 필요합니다." } };
  }

  if (action === "update") {
    if (!patch || typeof patch !== "object" || Object.keys(patch).length === 0) {
      return { ok: false, error: { code: "INVALID_ARGS", message: "수정(action=update)에는 patch가 필요합니다." } };
    }
    const normalized = applyEventPatch(target, patch, { nowMs: ctx.nowMs });
    if (!normalized.ok) {
      return { ok: false, error: { code: "INVALID_PATCH", message: "수정 값이 규칙과 맞지 않습니다.", details: normalized.errors } };
    }
    return { ok: true, target, normalized: normalized.event };
  }
  return { ok: true, target };
}

async function execEditEvent(args, ctx, fam) {
  const res = findEventByIdOrLookup(args, fam, ctx);
  if (!res.ok) {
    return { ok: false, error: res.error, badge: res.error.code === "AMBIGUOUS_MATCH" ? "기록 후보 여러 건" : "기록 수정 실패", changed: false };
  }
  const target = res.target;
  if (args.action === "delete") {
    const removed = await deleteFamilyEvent(ctx.store, ctx.code, target.id, ctx.nowMs);
    if (!removed) return fail("NOT_FOUND", "삭제할 기록을 찾을 수 없습니다.");
    return ok(
      {
        ok: true,
        action: "delete",
        eventId: target.id,
        deleted: { type: target.type, typeLabel: TYPE_LABELS[target.type], date: kstDateStr(target.startAt), time: eventView(target).time, label: eventLabel(target) },
        message: "기록을 삭제했습니다.",
      },
      "기록 1건 삭제",
      true,
    );
  }

  const normalized = res.normalized;
  const patch = {};
  for (const key of [...PATCH_COMMON_FIELDS, ...TYPE_FIELDS[target.type], "durationMin"]) {
    if (key in normalized && normalized[key] !== target[key]) patch[key] = normalized[key];
  }
  // 삭제된 필드(patch에서 빈 값/null)도 반영
  for (const key of [...PATCH_COMMON_FIELDS, ...TYPE_FIELDS[target.type], "durationMin"]) {
    if (!(key in normalized) && key in target) patch[key] = undefined;
  }
  const updated = await updateFamilyEvent(ctx.store, ctx.code, target.id, patch, ctx.nowMs);
  if (!updated) return fail("NOT_FOUND", "수정할 기록을 찾을 수 없습니다.");
  const changes = [];
  for (const key of Object.keys(patch)) {
    const from = target[key];
    const to = updated.after[key];
    if (from !== to) changes.push({ field: key, from: from ?? null, to: to ?? null });
  }
  return ok(
    {
      ok: true,
      action: "update",
      eventId: target.id,
      before: { type: target.type, time: eventView(target).time, date: kstDateStr(target.startAt), label: eventLabel(target) },
      after: { type: updated.after.type, time: eventView(updated.after).time, date: kstDateStr(updated.after.startAt), label: eventLabel(updated.after) },
      changes,
      message: `${eventLabel(target)} → ${eventLabel(updated.after)} 로 수정했습니다.`,
    },
    "기록 1건 수정",
    true,
  );
}

export { kstIso };
