// Gemini REST 클라이언트 — Workers/Node 공용(fetch만 사용)
// 기본 모델 gemini-2.5-flash, 실패(429·5xx·시간초과·네트워크) 시 gemini-2.0-flash 로 폴백.
// API 키는 요청 헤더(x-goog-api-key)로만 보내고 URL·로그·오류 메시지에 남기지 않는다.

export class GeminiError extends Error {
  constructor(message, { status = 0, model = "", code = "" } = {}) {
    super(message);
    this.name = "GeminiError";
    this.status = status;
    this.model = model;
    this.code = code;
  }
}

function isRetryable(err) {
  if (!(err instanceof GeminiError)) return false;
  // 404 = 해당 모델이 이 키에 제공되지 않음 → 폴백 모델로 계속
  return err.status === 0 || err.status === 404 || err.status === 429 || err.status >= 500;
}

export function createGeminiClient(options = {}) {
  const apiKey = options.apiKey || "";
  const primary = options.primary || "gemini-3.5-flash-lite";
  const fallback = options.fallback || "gemini-3.1-flash-lite";
  const embedModel = options.embedModel || "gemini-embedding-001";
  const embedFallback = options.embedFallback || "text-embedding-004";
  const baseUrl = options.baseUrl || "https://generativelanguage.googleapis.com/v1beta";
  const timeoutMs = options.timeoutMs ?? 30000;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const thinkingBudget = options.thinkingBudget ?? 0;
  const embedTimeoutMs = options.embedTimeoutMs ?? 12000;

  async function postJson(url, body, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const raw = await res.text();
      let json = null;
      try {
        json = JSON.parse(raw);
      } catch {
        /* not json */
      }
      return { status: res.status, ok: res.ok, json, raw };
    } catch (err) {
      const aborted = err?.name === "AbortError";
      throw new GeminiError(aborted ? `Gemini 응답 시간 초과(${timeout}ms)` : `Gemini 연결 실패: ${err?.message ?? err}`, {
        status: 0,
        code: aborted ? "TIMEOUT" : "NETWORK",
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function callGenerate(model, body) {
    const url = `${baseUrl}/models/${model}:generateContent`;
    const { status, ok, json, raw } = await postJson(url, body, timeoutMs);
    if (!ok) {
      const msg = json?.error?.message ? String(json.error.message).slice(0, 200) : String(raw ?? "").slice(0, 200);
      throw new GeminiError(`Gemini(${model}) HTTP ${status}: ${msg}`, { status, model });
    }
    return json;
  }

  /**
   * @param {{systemInstruction: string, contents: object[], tools?: object[]}} req
   * @returns {Promise<{text: string, functionCalls: {name: string, args: object}[], parts: object[], model: string, fallbackUsed: boolean, usage: object, finishReason: string|null, blocked: boolean, blockReason: string|null}>}
   */
  async function generate({ systemInstruction, contents, tools }) {
    const body = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
    };
    if (tools && tools.length > 0) {
      body.tools = [{ functionDeclarations: tools }];
      body.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
    }
    // 2.5 계열은 사고 토큰을 0으로(속도·무료 한도 절약). 3.x flash-lite는 기본이 빠름.
    if (primary.includes("2.5")) body.generationConfig.thinkingConfig = { thinkingBudget };

    const models = [primary, fallback].filter((m, i, a) => m && a.indexOf(m) === i);
    let lastErr = null;
    for (let i = 0; i < models.length; i += 1) {
      const model = models[i];
      try {
        const json = await callGenerate(model, body);
        return parseGenerateResponse(json, model, i > 0);
      } catch (err) {
        lastErr = err;
        if (!isRetryable(err)) break; // 400·401·403 은 폴백해도 소용없음
      }
    }
    throw lastErr;
  }

  async function embed(texts, taskType) {
    if (!apiKey || !Array.isArray(texts) || texts.length === 0) return null;
    for (const model of [embedModel, embedFallback]) {
      try {
        const body = {
          requests: texts.map((t) => ({
            model: `models/${model}`,
            content: { parts: [{ text: String(t).slice(0, 2000) }] },
            taskType,
            ...(model.startsWith("gemini-embedding") ? { outputDimensionality: 768 } : {}),
          })),
        };
        const { ok, json } = await postJson(`${baseUrl}/models/${model}:batchEmbedContents`, body, embedTimeoutMs);
        if (!ok || !json) continue;
        const vecs = (json.embeddings ?? []).map((e) => e.values);
        if (vecs.length === texts.length && vecs.every((v) => Array.isArray(v) && v.length > 0)) return vecs;
      } catch {
        // 다음 임베딩 모델 시도
      }
    }
    return null;
  }

  return {
    info: { primary, fallback, embedModel, hasKey: Boolean(apiKey) },
    generate,
    async embedDocuments(texts) {
      return embed(texts, "RETRIEVAL_DOCUMENT");
    },
    async embedQuery(text) {
      const v = await embed([text], "RETRIEVAL_QUERY");
      return v ? v[0] : null;
    },
  };
}

function parseGenerateResponse(json, model, fallbackUsed) {
  const usage = json?.usageMetadata
    ? {
        promptTokens: json.usageMetadata.promptTokenCount ?? null,
        candidateTokens: json.usageMetadata.candidatesTokenCount ?? null,
        totalTokens: json.usageMetadata.totalTokenCount ?? null,
      }
    : null;
  const candidates = json?.candidates ?? [];
  if (candidates.length === 0) {
    return {
      text: "",
      functionCalls: [],
      parts: [],
      model,
      fallbackUsed,
      usage,
      finishReason: null,
      blocked: true,
      blockReason: json?.promptFeedback?.blockReason ?? "NO_CANDIDATE",
    };
  }
  const cand = candidates[0];
  const parts = cand?.content?.parts ?? [];
  const functionCalls = parts
    .filter((p) => p.functionCall && p.functionCall.name)
    .map((p) => ({ name: p.functionCall.name, args: p.functionCall.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {} }));
  const text = parts
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("")
    .trim();
  return {
    text,
    functionCalls,
    parts,
    model,
    fallbackUsed,
    usage,
    finishReason: cand?.finishReason ?? null,
    blocked: false,
    blockReason: null,
  };
}
