import test from "node:test";
import assert from "node:assert/strict";
import { setupDemo, NOW } from "./helpers.js";
import { tokenize, searchMemories, cosine, SEARCHABLE_TYPES } from "../src/core/search.js";

test("tokenize: 조사 제거 + 한국어 bigram", () => {
  const t = tokenize("처음 뒤집은 날");
  assert.ok(t.includes("뒤집은"));
  assert.ok(t.includes("뒤집"));
  assert.ok(t.includes("처음"));
  const t2 = tokenize("이유식에 브로콜리 넣었는데!");
  assert.ok(t2.includes("이유식"));
  assert.ok(t2.includes("브로콜리"));
});

test("BM25: '처음 뒤집은 날' → 12-22 처음 뒤집기", async () => {
  const { fam } = await setupDemo();
  const res = await searchMemories(fam.events, { query: "처음 뒤집은 날" });
  assert.equal(res.mode, "bm25");
  assert.ok(res.count >= 1);
  assert.equal(res.results[0].date, "2026-12-22");
  assert.equal(res.results[0].title, "처음 뒤집기");
  assert.deepEqual(res.results[0].matchedBy, ["keyword"]);
  assert.equal(res.results[0].text, "오늘 처음으로 혼자 뒤집었다. 한 번 성공하고 뿌듯한 표정을 지었다.");
});

test("BM25: '웃음' → 처음 웃음 12-15", async () => {
  const { fam } = await setupDemo();
  const res = await searchMemories(fam.events, { query: "처음 웃음" });
  assert.equal(res.results[0].date, "2026-12-15");
  assert.equal(res.results[0].title, "처음 웃음");
});

test("BM25: 증상 메모 검색(콧물)", async () => {
  const { fam } = await setupDemo();
  const res = await searchMemories(fam.events, { query: "콧물" });
  assert.ok(res.results.some((r) => r.type === "symptom" && r.date === "2026-12-24"));
});

test("types 필터: 이유식만 검색", async () => {
  const { fam } = await setupDemo();
  const res = await searchMemories(fam.events, { query: "이유식", types: ["food"], limit: 10 });
  assert.ok(res.count > 0);
  assert.ok(res.results.every((r) => r.type === "food"));
});

test("관련 없는 질의는 결과 없음", async () => {
  const { fam } = await setupDemo();
  const res = await searchMemories(fam.events, { query: "자동차 엔진" });
  assert.equal(res.count, 0);
});

test("하이브리드: 임베딩 유사도(RRF) + 임베딩 캐시", async () => {
  const { fam } = await setupDemo();
  const events = fam.events.map((e) => ({ ...e }));
  const targetId = events.find((e) => e.title === "처음 웃음").id;
  let docCalls = 0;
  const embedder = {
    async embedDocuments(texts) {
      docCalls += 1;
      return texts.map((t) => (t.includes("웃") ? [1, 0, 0] : [0, 1, 0]));
    },
    async embedQuery() {
      return [1, 0, 0];
    },
  };
  const res = await searchMemories(events, { query: "자동차 엔진", embedder, limit: 5 });
  assert.equal(res.mode, "hybrid");
  assert.equal(res.count >= 1, true);
  assert.equal(res.results[0].eventId, targetId);
  assert.ok(res.results[0].matchedBy.includes("semantic"));
  assert.equal(res.newEmbeddings.length, res.candidates);

  // 임베딩을 캐시한 뒤에는 문서 임베딩을 다시 계산하지 않는다
  for (const n of res.newEmbeddings) {
    const ev = events.find((e) => e.id === n.id);
    ev.embedding = n.embedding;
  }
  docCalls = 0;
  const res2 = await searchMemories(events, { query: "자동차 엔진", embedder, limit: 5 });
  assert.equal(docCalls, 0);
  assert.equal(res2.newEmbeddings.length, 0);
  assert.equal(res2.results[0].eventId, targetId);
});

test("임베딩 실패 시 키워드 검색으로 폴백", async () => {
  const { fam } = await setupDemo();
  const embedder = {
    async embedDocuments() {
      throw new Error("embedding down");
    },
    async embedQuery() {
      throw new Error("embedding down");
    },
  };
  const res = await searchMemories(fam.events, { query: "처음 뒤집은 날", embedder });
  assert.equal(res.mode, "bm25");
  assert.equal(res.results[0].date, "2026-12-22");
});

test("cosine", () => {
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([1, 2, 3], [1, 2]), 0);
  assert.equal(cosine([], []), 0);
});
