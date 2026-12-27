// 로컬 서버 — 정적 UI(public/ 또는 dist/) + /api/* (src/core/http.js 공용 핸들러)
// Cloudflare Worker(src/worker/index.js)와 같은 API 코드를 그대로 쓴다.
//
// 실행: node src/server/index.js [--dist] [--port 8787]
// 환경: GEMINI_API_KEY(선택), AGIROK_DATA_PATH, AGIROK_MODE=demo, AGIROK_MODEL ...
//       AGIROK_TEST_NOW — 실측 재현용 고정 시각(테스트 전용, 예: 2026-12-27T20:47:00+09:00)
import http from "node:http";
import path from "node:path";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import { handleApi, SERVICE_VERSION } from "../core/http.js";
import { JsonFileStore } from "./json-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const argv = process.argv.slice(2);
const useDist = argv.includes("--dist");
const portIdx = argv.indexOf("--port");
const PORT = Number(portIdx >= 0 ? argv[portIdx + 1] : process.env.PORT || 8787);
const STATIC_DIR = path.join(ROOT, useDist ? "dist" : "public");
const DATA_PATH = process.env.AGIROK_DATA_PATH || path.join(ROOT, "data", "agirok.json");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), geolocation=()",
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const store = new JsonFileStore(DATA_PATH);
const TEST_NOW_MS = process.env.AGIROK_TEST_NOW ? Date.parse(process.env.AGIROK_TEST_NOW) : NaN;
const testNow = Number.isFinite(TEST_NOW_MS) ? () => TEST_NOW_MS : undefined;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 200 * 1024) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const filePath = path.resolve(STATIC_DIR, `.${rel}`);
  if (!filePath.startsWith(STATIC_DIR + path.sep) && filePath !== STATIC_DIR) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) return serveStatic(req, res, `${rel.replace(/\/$/, "")}/index.html`);
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": ext === ".html" || rel === "/sw.js" ? "no-cache" : "public, max-age=300",
      ...SECURITY_HEADERS,
    };
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end("Not Found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || `127.0.0.1:${PORT}`;
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname.startsWith("/api/")) {
      const method = (req.method || "GET").toUpperCase();
      let body;
      if (method !== "GET" && method !== "HEAD") {
        const buf = await readBody(req);
        if (buf.length > 0) body = buf;
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(", "));
        else if (typeof v === "string") headers.set(k, v);
      }
      const request = new Request(url.toString(), { method, headers, body });
      const response = await handleApi(request, { store, env: process.env, ...(testNow ? { now: testNow } : {}) });
      const out = Buffer.from(await response.arrayBuffer());
      const respHeaders = {};
      response.headers.forEach((v, k) => {
        respHeaders[k] = v;
      });
      respHeaders["x-agirok-version"] = SERVICE_VERSION;
      res.writeHead(response.status, respHeaders);
      res.end(out);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (err) {
    if (String(err?.message) === "BODY_TOO_LARGE") {
      res.writeHead(413, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: { code: "BODY_TOO_LARGE", message: "요청 본문이 너무 큽니다." } }));
      return;
    }
    res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: { code: "SERVER_ERROR", message: "서버 오류가 발생했어요." } }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  const mode = process.env.GEMINI_API_KEY && process.env.AGIROK_MODE !== "demo" ? "live (Gemini)" : "demo (규칙 기반)";
  // 키 값은 절대 출력하지 않는다.
  console.log(`[아기록] 로컬 서버 v${SERVICE_VERSION} — http://127.0.0.1:${PORT}`);
  console.log(`[아기록] 정적 폴더: ${useDist ? "dist/" : "public/"} · 데이터: ${DATA_PATH}`);
  console.log(`[아기록] 모드: ${mode}`);
});
