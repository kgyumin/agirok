// 정적 호스팅(GitHub Pages 등)용 '브라우저 내 체험 모드'.
//
// 이 앱은 서버(로컬 Node 또는 Cloudflare Worker)의 /api/* 와 대화한다.
// 서버 API 가 없는 정적 호스팅에서는 같은 에이전트 코어(src/core → dist/core)를
// 브라우저 안에서 실행해 체험 모드(규칙 기반 파서 + 실제 도구 5종)로 동작하게 한다.
//  - Gemini 호출(라이브 모드)은 서버에서만 일어난다. 브라우저에는 API 키가 없다.
//  - 기록은 이 브라우저의 localStorage 에만 저장된다(서버 전송 없음).
//  - 서버 API 가 있는 호스트(로컬 127.0.0.1, *.workers.dev)에서는 아무 일도 하지 않는다.
//
// 활성 조건: 호스트가 *.github.io 이거나 URL 에 ?staticdemo=1 이 있을 때.
// app.js 의 boot() 가 window.__agirokStaticDemoReady 를 await 한 뒤 API 호출을 시작한다.

const params = new URLSearchParams(location.search);
const IS_STATIC_HOST = location.hostname.endsWith(".github.io") || params.has("staticdemo");

if (IS_STATIC_HOST && !params.has("forceapi")) {
  window.__agirokStaticDemoReady = (async () => {
    const { handleApi } = await import("./core/http.js");

    const KEY = "agirok.static-demo.store.v1";
    const mem = new Map();
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        for (const [k, v] of Object.entries(obj || {})) mem.set(k, v);
      }
    } catch {
      /* 손상된 저장값은 무시하고 새로 시작 */
    }
    let saveTimer = null;
    const persist = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try {
          const obj = {};
          for (const [k, v] of mem) obj[k] = v;
          localStorage.setItem(KEY, JSON.stringify(obj));
        } catch {
          /* 저장 공간 부족 등 — 이번 세션은 메모리로만 동작 */
        }
      }, 60);
    };
    // MemoryStore 와 같은 인터페이스(getFamily/putFamily) + localStorage 동기화
    const store = {
      async getFamily(code) {
        const v = mem.get(code);
        return v ? structuredClone(v) : null;
      },
      async putFamily(code, family) {
        mem.set(code, structuredClone(family));
        persist();
      },
    };
    const env = { AGIROK_MODE: "demo", AGIROK_STATIC_DEMO: "1" };

    const realFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      let url = null;
      try {
        const raw = typeof input === "string" ? input : input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
        url = new URL(raw, location.href);
      } catch {
        url = null;
      }
      if (url && url.origin === location.origin && /^\/api(\/|$)/.test(url.pathname)) {
        let request;
        try {
          if (input instanceof Request) {
            request = input;
          } else {
            const method = String(init.method || "GET").toUpperCase();
            const headers = new Headers(init.headers || {});
            const body = init.body != null && method !== "GET" && method !== "HEAD" ? init.body : undefined;
            request = new Request(url.href, { method, headers, body });
          }
        } catch {
          request = new Request(url.href, { method: "GET" });
        }
        try {
          return await handleApi(request, { store, env });
        } catch (err) {
          console.error("[static-demo] api error", err);
          return new Response(
            JSON.stringify({ ok: false, error: { code: "STATIC_DEMO_ERROR", message: "체험 모드에서 요청을 처리하지 못했어요." } }),
            { status: 500, headers: { "content-type": "application/json; charset=utf-8" } },
          );
        }
      }
      return realFetch(input, init);
    };
  })();
}
