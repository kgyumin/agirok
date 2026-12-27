// Cloudflare Workers 진입점 (배포용 — 아직 배포하지 않은 로컬 1차 개발본)
// - /api/* → src/core/http.js 공용 핸들러 (KV 저장소, GEMINI_API_KEY 는 Worker Secret)
// - 그 외 → Workers Static Assets(dist/) 바인딩으로 서빙
//
// wrangler.toml: [assets] directory="./dist" binding="ASSETS" run_worker_first=["/api/*"]
import { handleApi } from "../core/http.js";
import { KvStore } from "../core/store.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (!env.AGIROK_KV) {
        return new Response(JSON.stringify({ ok: false, error: { code: "KV_NOT_BOUND", message: "KV 바인딩(AGIROK_KV)이 없습니다." } }), {
          status: 503,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      const store = new KvStore(env.AGIROK_KV);
      return handleApi(request, { store, env });
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not Found", { status: 404 });
  },
};
