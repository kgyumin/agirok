// 기억 검색 — 키워드 BM25 + (키가 있으면) 의미 임베딩 코사인 유사도 → RRF 융합 하이브리드.
// 외부 의존성 없이 Workers/Node 양쪽에서 동작한다.
import { kstParts } from "./time.js";
import { eventSearchDoc, eventLabel, TYPE_LABELS } from "./events.js";

export const SEARCHABLE_TYPES = ["milestone", "memo", "symptom", "food", "medication", "vaccination"];

const KOREAN_PARTICLES = [
  "에서는", "으로는", "에게서", "한테서", "이라고", "으로", "에서", "에게", "부터", "까지",
  "처럼", "보다", "하고", "이랑", "은", "는", "이", "가", "을", "를", "의", "에", "도", "만", "로", "와", "과", "랑", "요",
];

/** 검색용 토큰화: 소문자 + 조사 제거 + 한국어 문자 bigram */
export function tokenize(text) {
  const norm = String(text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return [];
  const tokens = [];
  for (const raw of norm.split(" ")) {
    if (!raw) continue;
    tokens.push(raw);
    let stripped = raw;
    for (const p of KOREAN_PARTICLES) {
      if (raw.length > p.length + 1 && raw.endsWith(p)) {
        stripped = raw.slice(0, -p.length);
        break;
      }
    }
    if (stripped !== raw) tokens.push(stripped);
    const chars = Array.from(stripped);
    if (chars.length >= 2 && /[\uac00-\ud7a3]/.test(stripped)) {
      for (let i = 0; i < chars.length - 1; i += 1) tokens.push(chars[i] + chars[i + 1]);
    }
  }
  return tokens;
}

function bm25Rank(docs, query, { k1 = 1.2, b = 0.75 } = {}) {
  const qTokens = [...new Set(tokenize(query))];
  if (qTokens.length === 0 || docs.length === 0) return [];
  const tokenized = docs.map((d) => tokenize(d.text));
  const avgdl = tokenized.reduce((s, t) => s + t.length, 0) / tokenized.length || 1;
  const df = new Map();
  for (const toks of tokenized) {
    for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const N = docs.length;
  const scored = [];
  docs.forEach((doc, i) => {
    const toks = tokenized[i];
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    const matched = [];
    for (const q of qTokens) {
      const f = tf.get(q);
      if (!f) continue;
      const n = df.get(q) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * toks.length) / avgdl)));
      matched.push(q);
    }
    if (score > 0) scored.push({ index: i, score, matched });
  });
  scored.sort((a, z) => z.score - a.score || a.index - z.index);
  return scored;
}

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * 기억 검색
 * @param {object[]} events
 * @param {{query: string, types?: string[], limit?: number, embedder?: {embedDocuments: Function, embedQuery: Function}}} opts
 */
export async function searchMemories(events, { query, types, limit = 5, embedder = null }) {
  const allowedTypes = (types && types.length ? types : SEARCHABLE_TYPES).filter((t) => SEARCHABLE_TYPES.includes(t));
  const docs = events
    .filter((e) => allowedTypes.includes(e.type))
    .map((e) => ({ event: e, text: eventSearchDoc(e) }))
    .filter((d) => d.text.length > 0);
  if (docs.length === 0) {
    return { query, mode: "bm25", results: [], count: 0, candidates: 0, newEmbeddings: [] };
  }

  const bm25 = bm25Rank(docs, query);
  const bm25RankOf = new Map(bm25.map((r, i) => [r.index, { rank: i + 1, score: r.score, matched: r.matched }]));

  let mode = "bm25";
  let vecRankOf = new Map();
  let simOf = new Map();
  const newEmbeddings = [];
  if (embedder) {
    try {
      const missing = docs.filter((d) => !Array.isArray(d.event.embedding));
      const computed = new Map();
      if (missing.length > 0 && typeof embedder.embedDocuments === "function") {
        const vectors = await embedder.embedDocuments(missing.map((d) => d.text));
        if (Array.isArray(vectors) && vectors.length === missing.length) {
          missing.forEach((d, i) => {
            if (Array.isArray(vectors[i]) && vectors[i].length > 0) {
              computed.set(d.event.id, vectors[i]);
              newEmbeddings.push({ id: d.event.id, embedding: vectors[i] });
            }
          });
        }
      }
      const qVec = typeof embedder.embedQuery === "function" ? await embedder.embedQuery(query) : null;
      if (Array.isArray(qVec) && qVec.length > 0) {
        const sims = [];
        docs.forEach((d, i) => {
          const v = computed.get(d.event.id) ?? d.event.embedding;
          if (!Array.isArray(v)) return;
          const sim = cosine(qVec, v);
          simOf.set(i, sim);
          sims.push({ index: i, sim });
        });
        const MIN_SIM = 0.25;
        const valid = sims.filter((s) => s.sim >= MIN_SIM).sort((a, z) => z.sim - a.sim || a.index - z.index);
        if (valid.length > 0) {
          vecRankOf = new Map(valid.map((s, i) => [s.index, i + 1]));
          mode = "hybrid";
        }
      }
    } catch {
      // 임베딩 실패 시 키워드 검색만으로 계속
      mode = "bm25";
      vecRankOf = new Map();
    }
  }

  const K = 60;
  const fused = [];
  docs.forEach((d, i) => {
    const bm = bm25RankOf.get(i);
    const vr = vecRankOf.get(i);
    if (!bm && !vr) return;
    let score = 0;
    if (bm) score += 1 / (K + bm.rank);
    if (vr) score += 1 / (K + vr);
    fused.push({
      index: i,
      score,
      matchedBy: [...(bm ? ["keyword"] : []), ...(vr ? ["semantic"] : [])],
      bm25Score: bm ? Math.round(bm.score * 1000) / 1000 : null,
      similarity: simOf.has(i) ? Math.round(simOf.get(i) * 1000) / 1000 : null,
      matchedTokens: bm ? bm.matched.slice(0, 6) : [],
    });
  });
  fused.sort((a, z) => z.score - a.score || (z.similarity ?? 0) - (a.similarity ?? 0));

  const results = fused.slice(0, limit).map((f) => {
    const ev = docs[f.index].event;
    const p = kstParts(ev.startAt);
    const displayText =
      [ev.text, ev.note].filter(Boolean).join(" — ") ||
      [ev.amountText, ev.name].filter(Boolean).join(" ") ||
      eventLabel(ev);
    return {
      eventId: ev.id,
      type: ev.type,
      typeLabel: TYPE_LABELS[ev.type],
      date: p.date,
      mmdd: `${Number(p.date.slice(5, 7))}-${p.date.slice(8, 10)}`,
      weekday: p.weekday,
      time: p.time,
      title: ev.title ?? ev.name ?? TYPE_LABELS[ev.type],
      text: displayText,
      label: eventLabel(ev),
      score: Math.round(f.score * 10000) / 10000,
      matchedBy: f.matchedBy,
      bm25Score: f.bm25Score,
      similarity: f.similarity,
      matchedTokens: f.matchedTokens,
    };
  });

  return { query, mode, results, count: results.length, candidates: docs.length, newEmbeddings };
}
