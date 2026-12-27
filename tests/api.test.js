import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../src/core/store.js";
import { handleApi, SERVICE_VERSION } from "../src/core/http.js";
import { NOW } from "./helpers.js";

function makeCaller(env = {}, llm = undefined) {
  const store = new MemoryStore();
  const call = async (method, path, body, headers = {}) => {
    const req = new Request(`http://local.test${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const res = await handleApi(req, { store, env, now: () => NOW, ...(llm !== undefined ? { llm } : {}) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, headers: res.headers };
  };
  return { store, call };
}

test("GET /api/health — 데모 모드(키 없음)", async () => {
  const { call } = makeCaller({});
  const r = await call("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.mode, "demo");
  assert.equal(r.json.model, null);
  assert.equal(r.json.demoCode, "0000");
  assert.equal(r.json.today, "2026-12-27");
  assert.equal(r.json.version, SERVICE_VERSION);
  assert.equal(JSON.stringify(r.json).includes("AIza"), false);
});

test("GET /api/health — 라이브 모드(키 있는 llm 주입 시 키 값은 노출하지 않음)", async () => {
  const fakeLlm = { info: { primary: "m1", fallback: "m2", embedModel: "e", hasKey: true } };
  const { call } = makeCaller({}, fakeLlm);
  const r = await call("GET", "/api/health");
  assert.equal(r.json.mode, "live");
  assert.equal(r.json.model, "m1");
  assert.equal(r.json.embeddings, true);
});

test("POST /api/family — 체험 데모(0000) 생성, 새 가족 생성·코드 형식", async () => {
  const { call } = makeCaller({});
  const demo = await call("POST", "/api/family", { code: "0000" });
  assert.equal(demo.status, 200);
  assert.equal(demo.json.family.profile.nickname, "하늘이");
  assert.equal(demo.json.family.profile.ageMonths, 11);
  assert.ok(demo.json.family.eventCount > 200);

  const created = await call("POST", "/api/family", { nickname: "콩이", ageMonths: 5 });
  assert.equal(created.status, 201);
  assert.match(created.json.family.code, /^\d{4}$/);
  assert.notEqual(created.json.family.code, "0000");
  assert.equal(created.json.family.eventCount, 0);
  const code = created.json.family.code;

  const joined = await call("POST", "/api/family", { code });
  assert.equal(joined.json.created, false);
  assert.equal(joined.json.family.profile.nickname, "콩이");

  const badCode = await call("POST", "/api/family", { code: "12ab" });
  assert.equal(badCode.status, 400);
  assert.equal(badCode.json.error.code, "INVALID_CODE");
  const badAge = await call("POST", "/api/family", { nickname: "콩이", ageMonths: 99 });
  assert.equal(badAge.json.error.code, "INVALID_AGE");
  const noNick = await call("POST", "/api/family", { ageMonths: 3 });
  assert.equal(noNick.status, 201);
  assert.equal(noNick.json.family.profile.nickname, "우리 아기");
});

test("새 가족: 빈 상태 API 들이 0 기반으로 동작", async () => {
  const { call } = makeCaller({});
  const created = await call("POST", "/api/family", { code: "4321", nickname: "콩이", ageMonths: 5 });
  assert.equal(created.status, 201);
  const summary = await call("GET", "/api/family/4321/summary");
  assert.equal(summary.json.day.eventCount, 0);
  assert.equal(summary.json.day.feed.totalMl, 0);
  assert.equal(summary.json.week.daysCount, 7);
  const doc = await call("GET", "/api/family/4321/doctor-note?days=7");
  assert.equal(doc.json.note.summary.eventCount, 0);
  assert.ok(doc.json.note.timelineText.includes("기록 없음"));
  const mem = await call("GET", "/api/family/4321/memories");
  assert.equal(mem.json.total, 0);
  const events = await call("GET", "/api/family/4321/events?date=2026-12-27");
  assert.equal(events.json.count, 0);
  const missing = await call("GET", "/api/family/9999/summary");
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, "FAMILY_NOT_FOUND");
});

test("POST /api/family/0000/chat — 데모 모드가 실제 도구를 호출하고 배지를 돌려준다", async () => {
  const { call } = makeCaller({});
  await call("POST", "/api/family", { code: "0000" });
  const r = await call("POST", "/api/family/0000/chat", { message: "오늘 수유 총량 어제랑 비교해줘" });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.mode, "demo");
  assert.equal(r.json.toolCalls.length, 1);
  assert.equal(r.json.toolCalls[0].name, "get_summary");
  assert.equal(r.json.toolCalls[0].badge, "오늘 요약 계산");
  assert.equal(r.json.guard.status, "pass");
  assert.ok(r.json.reply.includes("430ml"));
  assert.ok(r.json.reply.includes("40ml"));
  assert.equal(r.json.changed, false);
});

test("채팅 로그 저장 → changed=true, 요약에 반영", async () => {
  const { call } = makeCaller({});
  await call("POST", "/api/family", { code: "0000" });
  const before = await call("GET", "/api/family/0000/summary");
  const r = await call("POST", "/api/family/0000/chat", { message: "방금 5시 50분에 분유 130ml 먹였어" });
  assert.equal(r.json.changed, true);
  assert.equal(r.json.toolCalls[0].name, "log_events");
  const after = await call("GET", "/api/family/0000/summary");
  assert.equal(after.json.day.feed.totalMl, before.json.day.feed.totalMl + 130);
  // 대화 기록을 보내도 서버는 원문을 저장하지 않는다(이벤트만 저장)
  const listed = await call("GET", "/api/family/0000/events?date=2026-12-27");
  assert.equal(JSON.stringify(listed.json).includes("방금 5시 50분"), false);
});

test("채팅 입력 검증·에러", async () => {
  const { call } = makeCaller({});
  await call("POST", "/api/family", { code: "0000" });
  const empty = await call("POST", "/api/family/0000/chat", { message: "   " });
  assert.equal(empty.status, 400);
  assert.equal(empty.json.error.code, "INVALID_MESSAGE");
  const missing = await call("POST", "/api/family/5555/chat", { message: "안녕" });
  assert.equal(missing.status, 404);
});

test("PATCH/DELETE /events/:id — 수정·삭제가 요약에 반영", async () => {
  const { call } = makeCaller({});
  await call("POST", "/api/family", { code: "0000" });
  const evs = await call("GET", "/api/family/0000/events?date=2026-12-27");
  const feed4 = evs.json.events.find((e) => e.type === "feed" && e.time === "04:00");
  assert.equal(feed4.amountMl, 90);
  const patched = await call("PATCH", `/api/family/0000/events/${feed4.id}`, { patch: { amountMl: 100 } });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.event.label, "분유 100ml");
  assert.deepEqual(patched.json.changes, [{ field: "amountMl", from: 90, to: 100 }]);
  const sum = await call("GET", "/api/family/0000/summary");
  assert.equal(sum.json.day.feed.totalMl, 440);
  const bad = await call("PATCH", `/api/family/0000/events/${feed4.id}`, { patch: { amountMl: 900 } });
  assert.equal(bad.status, 400);
  assert.ok(["INVALID_PATCH", "INVALID_ARGS"].includes(bad.json.error.code));
  const del = await call("DELETE", `/api/family/0000/events/${feed4.id}`);
  assert.equal(del.json.deleted, true);
  const sum2 = await call("GET", "/api/family/0000/summary");
  assert.equal(sum2.json.day.feed.totalMl, 340);
  const gone = await call("DELETE", `/api/family/0000/events/${feed4.id}`);
  assert.equal(gone.status, 404);
});

test("문진표·검색 GET API", async () => {
  const { call } = makeCaller({});
  await call("POST", "/api/family", { code: "0000" });
  const doc = await call("GET", "/api/family/0000/doctor-note?days=3");
  assert.equal(doc.json.note.days, 3);
  assert.equal(doc.json.note.from, "2026-12-25");
  assert.equal(doc.json.note.summary.feverCount, 1);
  const doc14 = await call("GET", "/api/family/0000/doctor-note?days=99");
  assert.equal(doc14.json.note.days, 7); // 범위 밖은 7일로
  const s = await call("GET", `/api/family/0000/search?q=${encodeURIComponent("처음 뒤집기")}`);
  assert.equal(s.json.results[0].date, "2026-12-22");
  assert.equal(s.json.searchMode, "키워드(BM25)");
  const emptyQ = await call("GET", "/api/family/0000/search?q=");
  assert.equal(emptyQ.status, 400);
  const mem = await call("GET", "/api/family/0000/memories");
  assert.ok(mem.json.milestoneCount >= 3);
  assert.ok(mem.json.milestones.every((m) => m.type === "milestone"));
  const notFound = await call("GET", "/api/unknown/path");
  assert.equal(notFound.status, 404);
});

test("레이트 리밋: 같은 IP 에서 분당 40회 초과 시 429", async () => {
  const { call } = makeCaller({});
  await call("POST", "/api/family", { code: "0000" });
  const headers = { "x-forwarded-for": "203.0.113.77" };
  let last = null;
  for (let i = 0; i < 41; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    last = await call("POST", "/api/family/0000/chat", { message: "안녕" }, headers);
  }
  assert.equal(last.status, 429);
  assert.equal(last.json.error.code, "RATE_LIMITED");
  // 다른 IP 는 영향 없음
  const other = await call("POST", "/api/family/0000/chat", { message: "안녕" }, { "x-forwarded-for": "203.0.113.78" });
  assert.equal(other.status, 200);
});
