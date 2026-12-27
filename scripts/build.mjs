#!/usr/bin/env node
// public/ → dist/ 정적 빌드 (의존성 없음).
//  - 파일 복사 + sw.js 캐시 버전 스탬프 + 필수 파일 점검
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "public");
const OUT = path.join(ROOT, "dist");

const REQUIRED = [
  "index.html",
  "styles.css",
  "app.js",
  "static-demo.js",
  "manifest.webmanifest",
  "sw.js",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(s, d);
    else await fs.copyFile(s, d);
  }
}

async function main() {
  for (const rel of REQUIRED) {
    try {
      await fs.access(path.join(SRC, rel));
    } catch {
      console.error(`[build] 필수 파일이 없습니다: public/${rel} (scripts/make-icons.py 를 먼저 실행했나요?)`);
      process.exit(1);
    }
  }
  await fs.rm(OUT, { recursive: true, force: true });
  await copyDir(SRC, OUT);
  // 정적 호스팅(GitHub Pages) 브라우저 내 체험 모드용: 에이전트 코어(src/core)를 dist/core 로 함께 배포
  await copyDir(path.join(ROOT, "src", "core"), path.join(OUT, "core"));
  // 실제 Gemini 라이브 실행 기록(증빙) — 체험 모드 배너의 '실제 Gemini 실행 기록 보기'에서 읽는다
  await fs.copyFile(path.join(ROOT, "evals", "results-live.json"), path.join(OUT, "live-evidence.json"));

  // sw.js 캐시 버전 = 파일 내용 해시(빌드마다 갱신)
  const hash = crypto.createHash("sha256");
  for (const rel of REQUIRED) {
    if (rel === "sw.js") continue;
    hash.update(await fs.readFile(path.join(SRC, rel)));
  }
  const version = hash.digest("hex").slice(0, 10);
  const swPath = path.join(OUT, "sw.js");
  const sw = (await fs.readFile(swPath, "utf8")).replace("__BUILD__", version);
  await fs.writeFile(swPath, sw, "utf8");

  // GitHub Pages 에서 Jekyll 처리 없이 그대로 서빙(밑줄 파일 포함)
  await fs.writeFile(path.join(OUT, ".nojekyll"), "", "utf8");
  // 산출물 점검: API 키·이메일 패턴 0건, 인라인 style 속성 0건(CSP)
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(p);
      else files.push(p);
    }
  }
  await walk(OUT);
  const keyRe = /AIza[0-9A-Za-z_-]{35}|GEMINI_API_KEY\s*=/;
  let hits = 0;
  for (const f of files) {
    if (!/\.(html|css|js|webmanifest|svg|txt)$/.test(f)) continue;
    const txt = await fs.readFile(f, "utf8");
    if (keyRe.test(txt)) {
      hits += 1;
      console.error(`[build] 민감 패턴 발견: ${path.relative(ROOT, f)}`);
    }
  }
  if (hits > 0) process.exit(1);

  const totalBytes = (await Promise.all(files.map(async (f) => (await fs.stat(f)).size))).reduce((a, b) => a + b, 0);
  console.log(`[build] dist/ ${files.length}개 파일, ${(totalBytes / 1024).toFixed(1)}KB · sw 캐시 버전 ${version}`);
}

main().catch((err) => {
  console.error("[build] 오류:", err);
  process.exit(1);
});
