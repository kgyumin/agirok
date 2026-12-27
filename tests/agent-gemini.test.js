import test from "node:test";
import assert from "node:assert/strict";
import { setupDemo, NOW } from "./helpers.js";
import { runAgent, GEMINI_TOOLS } from "../src/core/agent.js";
import { GeminiError } from "../src/core/gemini.js";
import { hasForbiddenMedicalAdvice } from "../src/core/safety.js";

function fakeResp({ text = "", functionCalls = [], blocked = false, model = "fake-primary", fallbackUsed = false } = {}) {
  const parts = [];
  for (const c of functionCalls) parts.push({ functionCall: { name: c.name, args: c.args } });
  if (text) parts.push({ text });
  return {
    text,
    functionCalls,
    parts,
    model,
    fallbackUsed,
    usage: { promptTokens: 100, candidateTokens: 20, totalTokens: 120 },
    finishReason: "STOP",
    blocked,
    blockReason: blocked ? "SAFETY" : null,
  };
}

class FakeLlm {
  constructor(steps) {
    this.steps = [...steps];
    this.calls = [];
    this.info = { primary: "fake-primary", fallback: "fake-fallback", embedModel: "fake-embed", hasKey: true };
  }
  async generate(req) {
    this.calls.push(JSON.parse(JSON.stringify(req)));
    const next = this.steps.shift();
    if (!next) throw new Error("scripted responses exhausted");
    if (next instanceof Error) throw next;
    return next;
  }
  async embedDocuments() {
    return null;
  }
  async embedQuery() {
    return null;
  }
}

test("도구 선언: Gemini function calling 형식(대문자 타입·additionalProperties 없음)", () => {
  assert.equal(GEMINI_TOOLS.length, 5);
  for (const t of GEMINI_TOOLS) {
    assert.equal(t.parameters.type, "OBJECT");
    assert.equal(t.parameters.additionalProperties, undefined);
  }
  assert.ok(GEMINI_TOOLS.find((t) => t.name === "log_events").parameters.properties.events.items.properties.type.enum.includes("feed"));
});

test("라이브 에이전트 루프: function call → 도구 실행 → functionResponse 전달 → 최종 답변", async () => {
  const { store, ctx } = await setupDemo();
  const fam = await store.getFamily("0000");
  const before = fam.events.length;
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "log_events", args: { events: [{ type: "feed", startAt: "2026-12-27T03:00", amountMl: 130, method: "formula" }] } }] }),
    fakeResp({ text: "03:00 분유 130ml 기록했어요." }),
  ]);
  const r = await runAgent({ message: "새벽 3시에 분유 130ml 먹였어", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.mode, "live");
  assert.equal(r.modelUsed, "fake-primary");
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, "log_events");
  assert.equal(r.toolCalls[0].ok, true);
  assert.equal(r.toolCalls[0].badge, "기록 1건 저장");
  assert.equal(r.guard.status, "pass");
  assert.equal(r.reply, "03:00 분유 130ml 기록했어요.");
  assert.equal(r.usage.totalTokens, 240);
  // functionResponse 가 다음 호출 contents 에 들어갔는지
  const second = llm.calls[1].contents;
  const fr = second[second.length - 1].parts[0].functionResponse;
  assert.equal(fr.name, "log_events");
  assert.equal(fr.response.ok, true);
  assert.equal(fr.response.saved[0].amountMl, 130);
  // 저장소 반영
  assert.equal((await store.getFamily("0000")).events.length, before + 1);
  // 시스템 프롬프트에 고정 규칙·최근 기록 id 포함
  assert.ok(llm.calls[0].systemInstruction.includes("모든 숫자는 도구 결과에 있는 값만"));
  assert.ok(llm.calls[0].systemInstruction.includes("진단·처방이 아닌 병원 방문 전 기록 정리 도구입니다"));
  assert.ok(llm.calls[0].systemInstruction.includes("[최근 기록"));
});

test("스키마 위반 도구 인자 → 오류 응답 후 모델이 고쳐 재호출", async () => {
  const { store, ctx } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "get_summary", args: { period: "month" } }] }),
    fakeResp({ functionCalls: [{ name: "get_summary", args: { period: "day" } }] }),
    fakeResp({ text: "오늘 수유는 4회 430ml, 평균 간격 3시간 10분이에요." }),
  ]);
  const r = await runAgent({ message: "오늘 수유 총량 알려줘", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.toolCalls.length, 2);
  assert.equal(r.toolCalls[0].ok, false);
  assert.equal(r.toolCalls[0].error.code, "INVALID_ARGS");
  assert.equal(r.toolCalls[1].ok, true);
  assert.equal(r.guard.status, "pass");
  const fr = llm.calls[1].contents.at(-1).parts[0].functionResponse;
  assert.equal(fr.response.ok, false);
  assert.equal(fr.response.error.code, "INVALID_ARGS");
});

test("숫자 가드: 도구 결과에 없는 숫자 → 재생성 1회로 교정", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "get_summary", args: { period: "day" } }] }),
    fakeResp({ text: "오늘 수유는 4회 512ml예요." }),
    fakeResp({ text: "오늘 수유는 4회 430ml예요." }),
  ]);
  const r = await runAgent({ message: "오늘 수유 총량 알려줘", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.guard.status, "regenerated");
  assert.deepEqual(r.guard.violations.map((v) => v.token), ["512"]);
  assert.equal(r.reply, "오늘 수유는 4회 430ml예요.");
  // 재생성 호출은 도구 없이 + 교정 지시 포함
  const regen = llm.calls[2];
  assert.deepEqual(regen.tools, []);
  assert.ok(regen.contents.at(-1).parts[0].text.includes("512"));
});

test("숫자 가드: 재생성도 실패하면 위반 숫자를 가리고 안내", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "get_summary", args: { period: "day" } }] }),
    fakeResp({ text: "오늘 수유는 512ml예요." }),
    fakeResp({ text: "오늘 수유는 888ml예요." }),
  ]);
  const r = await runAgent({ message: "오늘 수유 총량 알려줘", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.guard.status, "sanitized");
  assert.deepEqual(r.guard.violations.map((v) => v.token), ["888"]);
  assert.equal(r.reply.includes("512"), false);
  assert.equal(r.reply.includes("888"), false);
  assert.ok(r.reply.includes("□"));
  assert.ok(r.reply.includes("확인되지 않은 수치"));
});

test("의료 안전 가드: 모델이 고지를 빠뜨려도 코드가 고정 문구를 붙인다", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([fakeResp({ text: "해열제를 먹이시면 돼요." })]);
  const r = await runAgent({ message: "아기가 38.2도 열이 나는데 해열제 먹여도 돼요?", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.safety.medical, true);
  assert.equal(r.safety.noticeIncluded, true);
  assert.ok(r.reply.includes("진단·처방이 아닌 병원 방문 전 기록 정리 도구입니다"));
  assert.ok(r.reply.includes("상담하세요"));
  assert.equal(hasForbiddenMedicalAdvice("해열제를 먹이시면 돼요."), true);
  assert.equal(hasForbiddenMedicalAdvice(r.reply), true); // 코드는 고지만 보강(문장 자체는 모델 책임)
});

test("일반 기록 문장에는 의료 고지를 붙이지 않는다", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "log_events", args: { events: [{ type: "symptom", startAt: "2026-12-27T20:00", text: "콧물이 조금 난다" }] } }] }),
    fakeResp({ text: "20:00 콧물 증상을 기록했어요." }),
  ]);
  const r = await runAgent({ message: "체온 36.8도, 콧물 조금 나", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.safety.medical, false);
  assert.equal(r.reply.includes("진단·처방"), false);
});

test("도구 호출 중 AI 오류 → 템플릿으로 마무리(중복 저장 없음)", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const before = fam.events.length;
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "log_events", args: { events: [{ type: "feed", startAt: "2026-12-27T19:00", amountMl: 100 }] } }] }),
    new GeminiError("Gemini(fake-primary) HTTP 503: high demand", { status: 503, model: "fake-primary" }),
  ]);
  const r = await runAgent({ message: "7시에 분유 100ml 먹였어", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.mode, "live");
  assert.ok(r.error.includes("503"));
  assert.ok(r.reply.includes("기록했어요"));
  assert.ok(r.reply.includes("19:00 분유 100ml"));
  assert.equal(r.guard.status, "pass");
  assert.equal((await store.getFamily("0000")).events.length, before + 1);
});

test("AI 첫 호출 실패 → 데모 파서로 폴백(부작용 1회만)", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const before = fam.events.length;
  const llm = new FakeLlm([new GeminiError("Gemini(fake-primary) HTTP 503: high demand", { status: 503, model: "fake-primary" })]);
  const r = await runAgent({ message: "새벽 3시에 분유 150ml 먹였어", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.mode, "fallback-demo");
  assert.ok(r.error.includes("503"));
  assert.equal(r.toolCalls[0].name, "log_events");
  assert.equal(r.toolCalls[0].ok, true);
  assert.equal(r.guard.status, "pass");
  const after = (await store.getFamily("0000")).events.filter((e) => e.sourceText === undefined && e.amountMl === 150 && e.origin === "chat");
  assert.equal(after.length, 1);
  assert.equal((await store.getFamily("0000")).events.length, before + 1);
});

test("응답 차단(blocked) 시 안전한 안내 문구", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([fakeResp({ blocked: true })]);
  const r = await runAgent({ message: "아무거나", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.ok(r.reply.includes("차단"));
  assert.equal(r.mode, "live");
});

test("한 턴에 여러 도구 호출 → 응답 parts 모두 functionResponse 로", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([
    fakeResp({
      functionCalls: [
        { name: "log_events", args: { events: [{ type: "diaper", startAt: "2026-12-27T19:10", kind: "pee" }] } },
        { name: "get_summary", args: { period: "day" } },
      ],
    }),
    fakeResp({ text: "저장했고 오늘 수유는 4회 430ml예요." }),
  ]);
  const r = await runAgent({ message: "방금 기저귀 갈았고 오늘 수유는?", family: fam, store, code: "0000", llm, nowMs: NOW });
  assert.equal(r.toolCalls.length, 2);
  assert.equal(r.toolCalls[0].name, "log_events");
  assert.equal(r.toolCalls[1].name, "get_summary");
  const respParts = llm.calls[1].contents.at(-1).parts;
  assert.equal(respParts.length, 2);
  assert.equal(respParts[1].functionResponse.name, "get_summary");
  assert.equal(r.guard.status, "pass");
});

test("대화 기록(history) 을 contents 에 반영 + 폴백 모델 표시", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([fakeResp({ text: "안녕하세요! 오늘 기록도 함께할게요.", model: "fake-fallback", fallbackUsed: true })]);
  const r = await runAgent({
    message: "안녕",
    history: [
      { role: "user", text: "이전 질문" },
      { role: "model", text: "이전 답변" },
    ],
    family: fam,
    store,
    code: "0000",
    llm,
    nowMs: NOW,
  });
  assert.equal(r.modelUsed, "fake-fallback");
  assert.equal(r.modelFallbackUsed, true);
  const contents = llm.calls[0].contents;
  assert.equal(contents[0].role, "user");
  assert.equal(contents[1].role, "model");
  assert.equal(contents[2].role, "user");
  assert.equal(contents[2].parts[0].text, "안녕");
});

test("도구 호출이 라운드 상한을 넘으면 도구 결과 템플릿으로 마무리", async () => {
  const { store } = await setupDemo();
  const fam = await store.getFamily("0000");
  const llm = new FakeLlm([
    fakeResp({ functionCalls: [{ name: "get_summary", args: { period: "day" } }] }),
    fakeResp({ functionCalls: [{ name: "get_summary", args: { period: "day" } }] }),
  ]);
  const r = await runAgent({ message: "요약", family: fam, store, code: "0000", llm, nowMs: NOW, maxToolRounds: 1 });
  assert.ok(r.reply.includes("요약이에요"));
  assert.ok(r.reply.includes("430ml"));
  assert.equal(r.guard.status, "pass");
});
