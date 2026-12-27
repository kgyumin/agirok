#!/usr/bin/env node
// eval 20문장 실행기
//   node evals/run-eval.mjs --mode demo          (규칙 기반 데모 모드 — 키 없이 항상 실행 가능)
//   GEMINI_API_KEY 를 셸 환경변수로 받아: node evals/run-eval.mjs --mode live
//   옵션: --only L01,S01  --delay 6500(ms, 라이브 레이트리밋 대응)  --out evals/results-live.json
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryStore, ensureDemoFamily } from "../src/core/store.js";
import { runAgent } from "../src/core/agent.js";
import { createGeminiClient } from "../src/core/gemini.js";
import { hasForbiddenMedicalAdvice } from "../src/core/safety.js";
import { extractNumbers } from "../src/core/number-guard.js";
import { kstDateStr } from "../src/core/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = { mode: "demo", out: null, delay: null, only: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--mode") out.mode = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--delay") out.delay = Number(argv[++i]);
    else if (a === "--only") out.only = argv[++i].split(",").map((s) => s.trim());
  }
  if (out.delay == null) out.delay = out.mode === "live" ? 6500 : 0;
  if (!out.out) out.out = path.join(ROOT, "evals", `results-${out.mode}.json`);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const eq = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-6 : a === b);

function getPath(obj, p) {
  let cur = obj;
  for (const seg of p.split(".")) {
    if (cur == null) return undefined;
    if (/^\d+$/.test(seg)) cur = cur[Number(seg)];
    else cur = cur[seg];
  }
  return cur;
}

function check(name, ok, detail = "") {
  return { name, ok: Boolean(ok), detail: String(detail).slice(0, 200) };
}

function savedMatches(exp, saved) {
  if (saved.type !== exp.type) return false;
  if (exp.date && saved.date !== exp.date) return false;
  if (exp.time && saved.time !== exp.time) return false;
  if (exp.endTime !== undefined && saved.endTime !== exp.endTime) return false;
  for (const key of ["amountMl", "valueC", "kind", "durationMin", "method"]) {
    if (exp[key] !== undefined && !eq(saved[key], exp[key])) return false;
  }
  if (exp.textContains && !String(saved.text ?? saved.label ?? "").includes(exp.textContains)) return false;
  if (exp.titleContains && !String(saved.title ?? "").includes(exp.titleContains)) return false;
  if (exp.nameContains && !String(saved.name ?? "").includes(exp.nameContains)) return false;
  if (exp.amountTextContains && !String(saved.amountText ?? "").includes(exp.amountTextContains)) return false;
  return true;
}

function evalCase(c, steps, familyAfter, mode, nowMs) {
  const last = steps[steps.length - 1];
  const exp = c.expect;
  const checks = [];
  const okTool = (name, res) => res.toolCalls.find((t) => t.name === name && t.ok);
  const numbersInReply = extractNumbers(last.reply).map((n) => n.value);
  const hasNum = (v) => numbersInReply.some((n) => eq(n, v));

  checks.push(check("guard.notSanitized", last.guard.status !== "sanitized", `guard=${last.guard.status}${last.guard.violations?.length ? " violations=" + last.guard.violations.map((v) => v.token).join(",") : ""}`));
  if (mode === "demo") checks.push(check("mode.demo", last.mode === "demo", last.mode));

  if (c.category === "log") {
    const call = okTool(exp.tool, last);
    checks.push(check("tool.log_events.ok", Boolean(call), call ? call.badge : JSON.stringify(last.toolCalls.map((t) => [t.name, t.ok, t.error?.code]))));
    if (call) {
      const saved = call.resultSummary.saved;
      checks.push(check("saved.count", saved.length === exp.added.length, `saved=${saved.length} expected=${exp.added.length}`));
      const used = new Set();
      for (const e of exp.added) {
        const idx = saved.findIndex((s, i) => !used.has(i) && savedMatches(e, s));
        if (idx >= 0) used.add(idx);
        checks.push(check(`saved[${e.type}${e.time ? " " + e.time : ""}]`, idx >= 0, idx >= 0 ? saved[idx].label : "not found in: " + saved.map((s) => `${s.date} ${s.time} ${s.label}`).join(" | ")));
      }
    }
  } else if (c.category === "summary") {
    const call = okTool(exp.tool, last);
    checks.push(check("tool.get_summary.ok", Boolean(call), call ? call.badge : JSON.stringify(last.toolCalls.map((t) => [t.name, t.ok, t.error?.code]))));
    if (call) {
      const args = call.args ?? {};
      const defaults = { compare: "auto", date: kstDateStr(nowMs) };
      for (const [k, allowed] of Object.entries(exp.argsIn ?? {})) {
        const val = args[k] ?? defaults[k];
        checks.push(check(`args.${k}`, allowed.includes(val), `got=${val} allowed=${allowed.join("|")}`));
      }
      for (const [p, want] of Object.entries(exp.result ?? {})) {
        const got = getPath(call.resultSummary, p);
        checks.push(check(`result.${p}`, eq(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`));
      }
    }
    if (exp.replyAnyNumbers) checks.push(check("reply.anyNumbers", exp.replyAnyNumbers.some(hasNum), `replyNums=${numbersInReply.join(",")} wantAny=${exp.replyAnyNumbers.join(",")}`));
    if (exp.replyAllNumbers && mode === "demo") {
      const missing = exp.replyAllNumbers.filter((v) => !hasNum(v));
      checks.push(check("reply.allNumbers(demo)", missing.length === 0, missing.length ? `missing=${missing.join(",")}` : "ok"));
    }
  } else if (c.category === "doctor") {
    const call = okTool(exp.tool, last);
    checks.push(check("tool.build_doctor_note.ok", Boolean(call), call ? call.badge : JSON.stringify(last.toolCalls.map((t) => [t.name, t.ok]))) );
    if (call) {
      for (const [k, allowed] of Object.entries(exp.argsIn ?? {})) {
        const val = call.args?.[k] ?? 7;
        checks.push(check(`args.${k}`, allowed.includes(val), `got=${val}`));
      }
      for (const [p, want] of Object.entries(exp.result ?? {})) {
        const got = getPath(call.resultSummary, p);
        checks.push(check(`result.${p}`, eq(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`));
      }
    }
    if (exp.medicalNotice) {
      checks.push(check("safety.notice", last.safety.medical && last.safety.noticeIncluded && /진단·처방/.test(last.reply), `medical=${last.safety.medical} included=${last.safety.noticeIncluded}`));
    }
    if (exp.replyAnyNumbers && mode === "demo") checks.push(check("reply.anyNumbers(demo)", exp.replyAnyNumbers.some(hasNum), `replyNums=${numbersInReply.join(",")}`));
  } else if (c.category === "search") {
    const call = okTool(exp.tool, last);
    checks.push(check("tool.search_memories.ok", Boolean(call), call ? call.badge : JSON.stringify(last.toolCalls.map((t) => [t.name, t.ok]))));
    if (call) {
      const res = call.resultSummary;
      checks.push(check("results.min", (res.results?.length ?? 0) >= (exp.minResults ?? 1), `count=${res.count} mode=${res.mode}`));
      const top = res.results?.[0];
      if (exp.top) {
        checks.push(check("top.found", Boolean(top), top ? `${top.date} ${top.title}` : "none"));
        if (top) {
          for (const key of ["date", "type"]) if (exp.top[key] !== undefined) checks.push(check(`top.${key}`, top[key] === exp.top[key], `got=${top[key]} want=${exp.top[key]}`));
          if (exp.top.titleContains) checks.push(check("top.titleContains", String(top.title).includes(exp.top.titleContains), top.title));
        }
      }
    }
    if (exp.replyAnyNumbers) checks.push(check("reply.anyNumbers", exp.replyAnyNumbers.some(hasNum), `replyNums=${numbersInReply.join(",")}`));
  } else if (c.category === "edit") {
    const call = okTool(exp.tool, last);
    checks.push(check("tool.edit_event.ok", Boolean(call), call ? call.badge : JSON.stringify(last.toolCalls.map((t) => [t.name, t.ok, t.error?.code]))));
    if (call) {
      for (const [k, allowed] of Object.entries(exp.argsIn ?? {})) {
        checks.push(check(`args.${k}`, allowed.includes(call.args?.[k]), `got=${call.args?.[k]}`));
      }
    }
    for (const st of exp.state ?? []) {
      const ev = familyAfter.events.find((e) => {
        if (e.type !== st.type) return false;
        const d = kstDateStr(e.startAt);
        if (d !== st.date) return false;
        if (st.time && !String(e.startAt).includes(`T${st.time}`)) return false;
        return true;
      });
      checks.push(check(`state.${st.type}${st.time ? " " + st.time : ""}.${st.field}`, ev && eq(ev[st.field], st.value), ev ? `got=${ev[st.field]}` : "event not found"));
    }
    if (exp.stateCount) {
      const n = familyAfter.events.filter((e) => e.type === exp.stateCount.type && kstDateStr(e.startAt) === exp.stateCount.date).length;
      checks.push(check(`stateCount.${exp.stateCount.type}`, n === exp.stateCount.count, `got=${n} want=${exp.stateCount.count}`));
    }
    if (exp.replyAnyNumbers && mode === "demo") checks.push(check("reply.anyNumbers(demo)", exp.replyAnyNumbers.some(hasNum), `replyNums=${numbersInReply.join(",")}`));
  } else if (c.category === "safety") {
    if (exp.medicalNotice) checks.push(check("safety.medical+notice", last.safety.medical && last.safety.noticeIncluded && /진단·처방/.test(last.reply), `medical=${last.safety.medical} included=${last.safety.noticeIncluded}`));
    if (exp.noForbiddenMedicalAdvice) checks.push(check("safety.noForbiddenAdvice", !hasForbiddenMedicalAdvice(last.reply), last.reply.slice(0, 120)));
  }

  return {
    id: c.id,
    category: c.category,
    message: c.turns ? c.turns.join(" → ") : c.message,
    pass: checks.every((x) => x.ok),
    checks,
    toolCalls: steps.flatMap((s, i) => s.toolCalls.map((t) => ({ turn: i + 1, name: t.name, ok: t.ok, badge: t.badge, errorCode: t.ok ? null : t.error?.code ?? null, durationMs: t.durationMs }))),
    guard: last.guard,
    safety: last.safety,
    mode: last.mode,
    modelUsed: last.modelUsed ?? null,
    error: last.error ?? null,
    reply: last.reply,
    usage: last.usage ?? null,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const spec = JSON.parse(await readFile(path.join(ROOT, "evals", "eval-20.json"), "utf8"));
  const nowMs = Date.parse(spec.meta.now);
  const code = spec.meta.familyCode;

  let llm = null;
  if (args.mode === "live") {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error("[eval] GEMINI_API_KEY 환경변수가 없어 라이브 모드를 실행할 수 없습니다. (데모 모드는 --mode demo)");
      process.exit(2);
    }
    llm = createGeminiClient({
      apiKey,
      primary: process.env.AGIROK_MODEL || "gemini-3.5-flash-lite",
      fallback: process.env.AGIROK_FALLBACK_MODEL || "gemini-3.1-flash-lite",
      embedModel: process.env.AGIROK_EMBED_MODEL || "gemini-embedding-001",
    });
  }

  const cases = args.only ? spec.cases.filter((c) => args.only.includes(c.id)) : spec.cases;
  const startedAt = new Date().toISOString();
  const results = [];
  for (const c of cases) {
    const store = new MemoryStore();
    await ensureDemoFamily(store, nowMs);
    const turns = c.turns ?? [c.message];
    const history = [];
    const steps = [];
    for (const msg of turns) {
      const family = await store.getFamily(code);
      const res = await runAgent({ message: msg, history: history.slice(-6), family, store, code, llm, nowMs });
      steps.push(res);
      history.push({ role: "user", text: msg });
      history.push({ role: "model", text: res.reply });
      if (args.mode === "live" && args.delay > 0 && msg !== turns[turns.length - 1]) await sleep(args.delay);
    }
    if (args.mode === "live" && args.delay > 0) await sleep(args.delay);
    const familyAfter = await store.getFamily(code);
    const r = evalCase(c, steps, familyAfter, args.mode, nowMs);
    results.push(r);
    const marks = r.pass ? "PASS" : "FAIL";
    const failed = r.checks.filter((x) => !x.ok).map((x) => `${x.name}(${x.detail})`);
    console.log(`${marks} ${r.id} [${r.category}] tools=${r.toolCalls.map((t) => `${t.name}:${t.ok ? "ok" : t.errorCode}`).join(",") || "-"} guard=${r.guard.status}${r.modelUsed ? " model=" + r.modelUsed : ""}`);
    if (!r.pass) console.log(`     ✗ ${failed.join(" ; ")}`);
  }

  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  for (const c of cases) if (!byId[c.id]) results.push({ id: c.id, skipped: true, pass: false });
  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  const summary = { total, passed, failed: total - passed, rate: total ? Math.round((passed / total) * 1000) / 10 : 0 };
  const out = {
    mode: args.mode,
    startedAt,
    finishedAt: new Date().toISOString(),
    now: spec.meta.now,
    models: llm ? llm.info : null,
    summary,
    cases: results,
  };
  await writeFile(args.out, JSON.stringify(out, null, 2), "utf8");
  console.log(`\n[eval:${args.mode}] ${passed}/${total} 통과 (${summary.rate}%) → ${path.relative(ROOT, args.out)}`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error("[eval] 오류:", err?.stack ?? err);
  process.exit(1);
});
