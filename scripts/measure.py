#!/usr/bin/env python3
"""
아기록 로컬 실측 + 스크린샷 (Playwright Chromium)

- 뷰포트: 390×844(모바일) · 1440×900(데스크톱)
- 전 화면(온보딩·대화·오늘·주간·문진표·기억): 가로 넘침 0 · 44px 미만 터치 대상 0 · 콘솔/페이지 에러 0 · 최소 글꼴
- 실제 조작 흐름: 체험 시작 → 한 줄 기록(도구 배지) → 요약 질문 → 주간 수정/삭제 → 문진표 복사/인쇄 CSS → 기억 검색
- 산출물:
    downloads/agirok_v1_{1_onboarding..6_memory}.png  (390×844 대표 스크린샷 6장)
    docs/screens/desktop-1440-*.png                    (1440×900 대조)
    docs/measure-results.json                          (실측 원본)

사용: dist 빌드 후  PATH=<node bin>:$PATH python3 scripts/measure.py
"""
from __future__ import annotations

import datetime
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
DOWNLOADS = ROOT.parent.parent / "downloads"
DOCS_SCREENS = ROOT / "docs" / "screens"
RESULT_JSON = ROOT / "docs" / "measure-results.json"

# 실측 기준일(오늘, KST) — 시드가 날짜에 상대적이므로 기대값도 오늘 날짜로 계산한다
KST = datetime.timezone(datetime.timedelta(hours=9))
MEASURE_DATE = datetime.datetime.now(KST).date()
MEASURE_NOW = f"{MEASURE_DATE.isoformat()}T20:47:00+09:00"
THREE_DAY_RANGE = f"{(MEASURE_DATE - datetime.timedelta(days=2)).isoformat()} ~ {MEASURE_DATE.isoformat()}"
FLIP_MMDD = (MEASURE_DATE - datetime.timedelta(days=5)).strftime("%m-%d")  # 시드의 '처음 뒤집기' = 오늘-5일

VIEWPORTS = [
    {"label": "390×844", "width": 390, "height": 844, "scale": 2, "mobile": True},
    {"label": "1440×900", "width": 1440, "height": 900, "scale": 1, "mobile": False},
]

MOBILE_SHOTS = {
    "onboarding": "agirok_v1_1_onboarding.png",
    "chat": "agirok_v1_2_chat.png",
    "today": "agirok_v1_3_today.png",
    "week": "agirok_v1_4_week.png",
    "doctor": "agirok_v1_5_doctor.png",
    "memory": "agirok_v1_6_memory.png",
}

MEASURE_JS = r"""
() => {
  const doc = document.documentElement;
  const overflow = doc.scrollWidth > window.innerWidth + 1;
  const overflowAmount = doc.scrollWidth - window.innerWidth;

  let minFont = 999;
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'TITLE']);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const text = (node.nodeValue || '').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el || skip.has(el.tagName)) continue;
    if (el.closest('[hidden]')) continue;
    const rects = el.getClientRects();
    if (rects.length === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const fs = parseFloat(cs.fontSize);
    if (!Number.isNaN(fs) && fs < minFont) minFont = fs;
  }

  const small = [];
  const labelOf = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const visible = (el) => {
    if (el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    return true;
  };
  const checkRect = (el, rect, desc) => {
    if (rect.width < 1 || rect.height < 1) return;
    if (rect.height < 43.5 || rect.width < 43.5) {
      small.push({ desc, w: Math.round(rect.width), h: Math.round(rect.height) });
    }
  };
  const controls = Array.from(document.querySelectorAll('a[href], button, input, select, summary, textarea'));
  for (const el of controls) {
    if (el.disabled) continue;
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = el.type || 'text';
      if (type === 'hidden') continue;
      checkRect(el, el.getBoundingClientRect(), `${tag}(${type}) ${labelOf(el)}`);
      continue;
    }
    if (tag === 'a' && getComputedStyle(el).display === 'inline') continue;
    const rect = el.getBoundingClientRect();
    if (rect.right < 0 || rect.left > window.innerWidth || rect.bottom < 0 || rect.top > window.innerHeight + 2000) continue;
    checkRect(el, rect, `${tag} ${labelOf(el)}`);
  }
  return {
    overflow,
    overflowAmount,
    minFont: Math.round(minFont * 10) / 10,
    smallCount: small.length,
    small: small.slice(0, 20),
    title: document.title,
    innerWidth: window.innerWidth,
    scrollWidth: doc.scrollWidth,
  };
}
"""


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(port: int, data_path: Path):
    node = shutil.which("node")
    if not node:
        print("node 를 찾을 수 없습니다. PATH 에 Node 22 bin 을 추가해 주세요.", file=sys.stderr)
        sys.exit(2)
    env = os.environ.copy()
    env["PORT"] = str(port)
    env["AGIROK_MODE"] = "demo"  # 실측은 규칙 기반(도구 호출·저장·계산 동일)으로 결정적으로
    env["AGIROK_DATA_PATH"] = str(data_path)
    env["AGIROK_TEST_NOW"] = MEASURE_NOW  # 하루 중 어느 시각에 돌려도 같은 결과가 나오도록 시드를 기준일 20:47 KST로 고정
    env.pop("GEMINI_API_KEY", None)  # 키는 실측 서버에 넘기지 않는다
    proc = subprocess.Popen(
        [node, "src/server/index.js", "--dist"],
        cwd=ROOT,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.time() + 12
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as res:
                if res.status == 200:
                    return proc
        except Exception:
            time.sleep(0.15)
    proc.terminate()
    raise RuntimeError("로컬 서버가 시작되지 않았습니다.")


def wait_until(page, expr: str, timeout_ms: int = 9000, desc: str = ""):
    """CSP(script-src 'self') 환경에서는 wait_for_function 이 eval 로 차단되므로 page.evaluate 폴링을 쓴다."""
    deadline = time.time() + timeout_ms / 1000.0
    last_err = None
    while time.time() < deadline:
        try:
            if page.evaluate(expr):
                return True
        except Exception as exc:  # noqa: BLE001
            last_err = exc
        page.wait_for_timeout(100)
    raise TimeoutError(f"wait_until timeout: {desc or expr[:80]} ({last_err})")


def check(checks: list, name: str, ok: bool, detail: str = ""):
    checks.append({"name": name, "ok": bool(ok), "detail": detail})
    return bool(ok)


def run_viewport(browser, vp, results):
    label = vp["label"]
    mobile = vp["mobile"]
    port = free_port()
    tmpdir = Path(tempfile.mkdtemp(prefix="agirok-measure-"))
    proc = start_server(port, tmpdir / "agirok.json")
    base = f"http://127.0.0.1:{port}"
    context = browser.new_context(
        viewport={"width": vp["width"], "height": vp["height"]},
        device_scale_factor=vp["scale"],
        locale="ko-KR",
        permissions=["clipboard-read", "clipboard-write"],
    )
    page = context.new_page()
    errors = []
    step_errors = {"current": []}

    def on_console(msg):
        if msg.type == "error":
            step_errors["current"].append(f"console: {msg.text[:240]}")

    def on_pageerror(err):
        step_errors["current"].append(f"pageerror: {str(err)[:240]}")

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)

    checks = []
    steps = []

    def measure(name: str, shot: bool = False):
        page.wait_for_timeout(180)
        res = page.evaluate(MEASURE_JS)
        rec = {
            "viewport": label,
            "screen": name,
            "overflow": res["overflow"],
            "overflowAmount": res["overflowAmount"],
            "minFont": res["minFont"],
            "smallCount": res["smallCount"],
            "small": res["small"],
            "consoleErrors": step_errors["current"][:],
        }
        steps.append(rec)
        check(checks, f"{name}: 가로 넘침 0", not res["overflow"], f"scrollWidth={res['scrollWidth']} inner={res['innerWidth']}")
        check(checks, f"{name}: 44px 미만 터치 대상 0", res["smallCount"] == 0, json.dumps(res["small"][:3], ensure_ascii=False))
        check(checks, f"{name}: 콘솔/페이지 에러 0", len(step_errors["current"]) == 0, "; ".join(step_errors["current"][:2]))
        step_errors["current"].clear()
        if shot:
            page.evaluate("const t = document.querySelector('#toast'); if (t) t.hidden = true")
            page.wait_for_timeout(60)
            if mobile:
                out = DOWNLOADS / MOBILE_SHOTS[name]
            else:
                out = DOCS_SCREENS / f"desktop-1440-{name}.png"
            page.screenshot(path=str(out), full_page=False)
            rec["screenshot"] = str(out.relative_to(ROOT.parent.parent))
        return res

    try:
        # ① 온보딩
        page.goto(base + "/", wait_until="load")
        page.wait_for_selector("#btn-demo", state="visible", timeout=8000)
        wait_until(page, "document.querySelector('#mode-banner') && document.querySelector('#mode-banner').textContent.includes('체험 모드')", 8000)
        measure("onboarding", shot=True)
        check(checks, "온보딩: 체험 모드 배너 표시", "체험 모드" in page.inner_text("#mode-banner"))

        # ② 채팅 — 체험 시작 → 한 줄 기록 → 요약 질문
        page.click("#btn-demo")
        page.wait_for_selector("#chat-list .msg", timeout=8000)
        page.wait_for_selector("#tabbar:not([hidden])", timeout=8000)
        wait_until(page, "document.querySelector('#family-chip-text').textContent.includes('하늘이')", 8000)
        check(checks, "체험 시작: 하늘이 · 11개월 프로필", "하늘이" in page.inner_text("#family-chip-text"))
        page.fill("#chat-input", "새벽 3시에 분유 150ml 먹였어")
        page.click("#btn-send")
        wait_until(page, "Array.from(document.querySelectorAll('#chat-list .tool-badge')).some(e => e.textContent.includes('log_events') && e.textContent.includes('기록 1건 저장'))", 10000)
        chat_logged = page.inner_text("#chat-list")
        check(checks, "채팅: 입력창 한 줄 → log_events 기록 1건 배지 + 03:00 분유 150ml", "03:00 분유 150ml" in chat_logged and "log_events · 기록 1건 저장" in chat_logged)
        page.click('#chat-suggest [data-suggest^="오늘 수유 총량"]')
        wait_until(page, "Array.from(document.querySelectorAll('#chat-list .tool-badge')).some(e => e.textContent.includes('get_summary') && e.textContent.includes('오늘 요약 계산'))", 10000)
        chat_text = page.inner_text("#chat-list")
        check(checks, "채팅: get_summary 도구 배지 + 숫자 가드 통과 칩", "숫자 가드 통과" in chat_text and "get_summary" in chat_text)
        # 시드 430ml + 방금 기록한 150ml = 580ml, 5회
        check(checks, "채팅: 요약 응답에 580ml·어제 같은 시각 비교 인용", "580ml" in chat_text and "어제 같은 시각" in chat_text, chat_text[-160:].replace("\n", " "))
        measure("chat", shot=True)

        # ③ 오늘
        page.click('.tab[data-screen="today"]')
        page.wait_for_selector("#today-body .kpi-grid", timeout=8000)
        today_text = page.inner_text("#today-body")
        check(checks, "오늘: 수유 580ml·5회 표시", "580" in today_text and "5회" in today_text)
        check(checks, "오늘: 수면 2시간 10분·기저귀 3회 표시", "2시간 10분" in today_text and "3회" in today_text)
        check(checks, "오늘: 어제 같은 시각 대비 표시", "어제 같은 시각 대비" in today_text)
        measure("today", shot=True)

        # ④ 주간 + 수정/삭제
        page.click('.tab[data-screen="week"]')
        page.wait_for_selector("#week-body .bars .bar", timeout=8000)
        check(checks, "주간: 7일 막대·수면 밴드·날짜 칩", page.locator("#week-body .bars .bar").count() == 7 and page.locator("#week-body .band-fill").count() == 7 and page.locator("#week-body .day-chip").count() == 7)
        measure("week", shot=True)

        rows_before = page.locator('#week-body [data-action="edit"]').count()
        check(checks, "주간: 오늘 기록 목록에 수정 버튼", rows_before >= 10, f"rows={rows_before}")
        page.locator('#week-body [data-action="edit"]').first.click()
        page.wait_for_selector("#modal:not([hidden]) #edit-amount", timeout=5000)
        measure("week_edit_modal")
        page.fill("#edit-amount", "130")
        page.click('#modal-form button[type="submit"]')
        page.wait_for_selector("#modal[hidden]", state="attached", timeout=5000)
        wait_until(page, "document.querySelector('#week-body').textContent.includes('분유 130ml')", 8000)
        check(checks, "주간: 수정 모달로 02:00 분유 120 → 130 저장", True, "분유 130ml")
        rows_after_edit = page.locator('#week-body [data-action="edit"]').count()
        page.locator('#week-body [data-action="delete"]').last.click()
        page.wait_for_timeout(600)
        wait_until(page, "document.querySelector('#toast') && document.querySelector('#toast').textContent.includes('삭제')", 5000)
        rows_after_delete = page.locator('#week-body [data-action="edit"]').count()
        check(checks, "주간: 삭제 버튼으로 기록 1건 삭제", rows_after_delete == rows_after_edit - 1, f"{rows_after_edit}→{rows_after_delete}")

        # ⑤ 문진표
        page.click('.tab[data-screen="doctor"]')
        page.wait_for_selector("#doctor-text", timeout=8000)
        doc_text = page.inner_text("#doctor-text")
        check(checks, "문진표: 7일 문진표 텍스트·하늘이 11개월", "하늘이 · 11개월 · 최근 7일" in doc_text, doc_text[:60].replace("\n", " "))
        check(checks, "문진표: 의료 고지 포함", "진단·처방이 아닌 병원 방문 전 기록 정리 도구" in doc_text)
        measure("doctor", shot=True)
        page.click('#doctor-body [data-days="3"]')
        wait_until(page, f"document.querySelector('#doctor-body').textContent.includes('최근 3일: {THREE_DAY_RANGE}')", 8000)
        check(checks, "문진표: 3일로 기간 전환", True)
        page.click("#btn-copy")
        wait_until(page, "document.querySelector('#toast') && document.querySelector('#toast').textContent.includes('복사')", 5000)
        try:
            clip = page.evaluate("navigator.clipboard.readText()")
        except Exception as exc:  # noqa: BLE001
            clip = f"__ERR__{exc}"
        check(checks, "문진표: 원클릭 복사 → 클립보드에 문진표 텍스트", "병원 방문 전 기록 정리" in str(clip) and "진단·처방이 아닌" in str(clip), str(clip)[:60].replace("\n", " "))
        page.emulate_media(media="print")
        page.wait_for_timeout(120)
        tab_display = page.evaluate("getComputedStyle(document.querySelector('#tabbar')).display")
        doc_display = page.evaluate("getComputedStyle(document.querySelector('#screen-doctor')).display")
        check(checks, "문진표: 인쇄 CSS — 탭바·헤더 숨김, 문진표만 출력", tab_display == "none" and doc_display != "none", f"tabbar={tab_display} doctor={doc_display}")
        page.emulate_media(media="screen")

        # ⑥ 기억
        page.click('.tab[data-screen="memory"]')
        page.wait_for_selector("#memory-body .mem-card", timeout=8000)
        mem_text = page.inner_text("#memory-body")
        check(checks, "기억: 첫 순간 타임라인에 처음 뒤집기·처음 웃음·첫 이", all(w in mem_text for w in ["처음 뒤집기", "처음 웃음", "첫 이"]))
        measure("memory", shot=True)
        page.fill("#memory-input", "처음 뒤집기")
        page.click("#btn-msearch")
        wait_until(page, "document.querySelector('#memory-body').textContent.includes('검색 결과')", 8000)
        res_text = page.inner_text("#memory-body")
        check(checks, f"기억: 검색 '처음 뒤집기' → {FLIP_MMDD} 결과 카드 + BM25 태그", FLIP_MMDD in res_text and "처음 뒤집기" in res_text and "키워드(BM25)" in res_text, res_text[:80].replace("\n", " "))
        measure("memory_results")

        # 저장소 반영 확인(편집 후 오늘 화면) — loadToday 가 새 요약을 그릴 때까지 기다린다
        page.click('.tab[data-screen="today"]')
        wait_until(page, "document.querySelector('#today-body') && document.querySelector('#today-body').textContent.includes('590ml')", 8000)
        today_after = page.inner_text("#today-body")
        # 02:00 분유 120→130 (+10) → 수유 590ml, 17:30 이유식 삭제 → 수유량 그대로 590ml
        check(checks, "수정 반영: 오늘 화면 수유 590ml·5회", "590" in today_after and "5회" in today_after, today_after[:120].replace("\n", " "))
    finally:
        context.close()
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        shutil.rmtree(tmpdir, ignore_errors=True)

    results["viewports"].append({"viewport": label, "steps": steps, "checks": checks})


def main():
    if not DIST.exists():
        print("dist/ 없음 — 먼저 node scripts/build.mjs 를 실행하세요.", file=sys.stderr)
        sys.exit(1)
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    DOCS_SCREENS.mkdir(parents=True, exist_ok=True)
    from playwright.sync_api import sync_playwright

    results = {"generatedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"), "viewports": []}
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for vp in VIEWPORTS:
                print(f"[measure] {vp['label']} …")
                run_viewport(browser, vp, results)
        finally:
            browser.close()

    all_checks = [c for v in results["viewports"] for c in v["checks"]]
    all_steps = [s for v in results["viewports"] for s in v["steps"]]
    summary = {
        "checks_total": len(all_checks),
        "checks_passed": sum(1 for c in all_checks if c["ok"]),
        "overflows": sum(1 for s in all_steps if s["overflow"]),
        "smallTouchTargets": sum(s["smallCount"] for s in all_steps),
        "consoleErrors": sum(len(s["consoleErrors"]) for s in all_steps),
        "minFontPx": min(s["minFont"] for s in all_steps) if all_steps else None,
    }
    results["summary"] = summary
    RESULT_JSON.parent.mkdir(parents=True, exist_ok=True)
    RESULT_JSON.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

    for v in results["viewports"]:
        for c in v["checks"]:
            if not c["ok"]:
                print(f"  ✗ [{v['viewport']}] {c['name']} — {c['detail']}")
    print(f"\n[measure] 체크 {summary['checks_passed']}/{summary['checks_total']} 통과 · 가로 넘침 {summary['overflows']} · 44px 미만 터치 {summary['smallTouchTargets']} · 콘솔 에러 {summary['consoleErrors']} · 최소 글꼴 {summary['minFontPx']}px")
    print(f"[measure] 결과: {RESULT_JSON.relative_to(ROOT.parent.parent)}")
    sys.exit(0 if summary["checks_passed"] == summary["checks_total"] else 1)


if __name__ == "__main__":
    main()
