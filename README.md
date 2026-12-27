# 아기록 — 한 줄이면 끝나는 우리 아기 기록 에이전트

> **"말하듯 한 줄 남기면 기록·집계·병원 문진표까지 만드는 육아 에이전트"**

밤 2시, 분유를 먹이고 나면 "몇 ml 먹였는지"가 기억나지 않습니다. 입력 항목이 많은 육아 앱은 3일 만에 끊기고, 병원 문진표는 늘 기억으로 씁니다.
**아기록**은 보호자가 말하듯 한 줄만 남기면 AI 에이전트가 도구를 스스로 골라 **구조화 저장 → 정확한 계산 → 병원 문진표 → 기억 검색**까지 처리하는 모바일 우선(390px) 웹 앱입니다.

| 항목 | 내용 |
|---|---|
| 공모전 | 세종사이버대학교 AI응용소프트웨어공학과 「일상을 바꿀 생성형 AI·AI 에이전트 활용 공모전」 출품작 |
| 개발 방식 | **A유형(프로그래밍 기반)** — Node.js 22 + Cloudflare Workers 호환 모듈 + 바닐라 JS PWA (런타임 의존성 0개) |
| 이 저장소 상태 | **공개 배포 (2026-12-27)** — GitHub `kgyumin/agirok` 푸시 · GitHub Pages 체험 URL **https://kgyumin.github.io/agirok/** (브라우저 내 규칙 기반 체험 모드). 라이브 Gemini 에이전트는 Cloudflare Workers(서버) 연결 시 동작 |
| 데모 데이터 | 가상 아기 **하늘이 · 11개월** (최근 14일 256건) — 실제 아이 이름·생일·연락처 등 개인정보 0건 |
| 검증 요약 | 단위 테스트 **92/92**, eval 20문장 **데모 20/20 · 라이브(Gemini) 20/20**, Playwright 실측 **88/88** (390×844·1440×900), 보안 스캔 **0 hits** |

---

## 1. 바로 보기 — 화면 6개 (390×844 실측 스크린샷)

| ① 온보딩 / 가족 코드 | ② 채팅(한 줄 기록 + 도구 배지) | ③ 오늘 요약 카드 |
|---|---|---|
| ![온보딩](docs/screens/mobile-390-1-onboarding.png) | ![채팅](docs/screens/mobile-390-2-chat.png) | ![오늘](docs/screens/mobile-390-3-today.png) |
| **④ 주간 타임라인 & 수정** | **⑤ 병원 7일 문진표** | **⑥ 기억 검색** |
| ![주간](docs/screens/mobile-390-4-week.png) | ![문진표](docs/screens/mobile-390-5-doctor.png) | ![기억](docs/screens/mobile-390-6-memory.png) |

데스크톱(1440×900) 대조 화면: [`docs/screens/desktop-1440-*.png`](docs/screens/) · 실측 원본: [`docs/measure-results.json`](docs/measure-results.json)

---

## 2. 문제 → 해결

```
[보호자]  "새벽 2시 분유 120, 4시에 90, 7시 기저귀 갈았어, 9시 이유식 반 그릇"
             │
             ▼   Gemini function calling (도구 5종 중 스스로 선택)
  ① 기록 (log_events)        ② 요약 (get_summary)        ③ 문진표 (build_doctor_note)
   자유 문장 → JSON 이벤트      도구가 정확히 계산             최근 7일 타임라인 1장
   02:00 분유 120ml · 분유      오늘 4회 430ml · 평균 2h50m    증상·체온·수유·수면·배변
   04:00 90ml · 배변 07:00      어제 같은 시각 대비 −40ml       → 복사 / 인쇄(PDF)
   03:00 이유식 반 그릇         수면 2h10m · 기저귀 3회
             │
             ▼
  ④ 기억 검색 (search_memories)  "처음 뒤집은 날 언제?" → 날짜·메모 카드
  ⑤ 수정 (edit_event)            "아까 4시 분유 90을 100으로" → 해당 기록 수정 · 삭제
             │
             ▼
   가족 공유(4자리 가족 코드) — 엄마·아빠가 같은 기록을 본다
```

**주요 기능 3**

1. **한 줄 기록** — 자유 문장(텍스트·음성 버튼)을 에이전트가 `log_events`로 호출해 수유(분유 ml·모유 분)·이유식·수면(시작~끝)·기저귀·체온·약·예방접종·첫 순간·증상·메모로 구조화 저장. 한 문장 속 여러 사건을 한 번에 뽑고, 응답마다 **`🔧 log_events · 기록 4건 저장` 도구 배지**가 붙는다.
2. **오늘·주간 요약 질의 — 계산은 도구가, 문장은 AI가** — "오늘 수유 총량 어제랑 비교해줘" → `get_summary`가 합계·횟수·평균 수유 간격·어제 같은 시각 대비를 코드로 계산. LLM은 결과값만 인용한다(**숫자 가드**).
3. **병원 가기 전 3분 문진표 + 기억 검색** — "내일 병원 가는데 최근 7일 문진표 만들어줘" → `build_doctor_note`가 날짜별 타임라인·체온(37.5℃ 이상 표시)·수유·수면·배변·복용 약·증상 메모를 한 장 텍스트로 정리(원클릭 복사 + 인쇄/PDF 저장 CSS). "처음 뒤집은 날?"은 `search_memories`가 **키워드 BM25 + 의미 임베딩 하이브리드**로 찾는다. 의료 질문에는 **"진단·처방이 아닌 병원 방문 전 기록 정리 도구"** 고지가 항상 붙는다.

---

## 3. 아키텍처

```
┌─────────────────────────── 브라우저 (모바일 우선 PWA, 390px) ───────────────────────────┐
│ public/  index.html · styles.css · app.js (바닐라 ES 모듈) · static-demo.js · sw.js · manifest.webmanifest │
│   화면 6: 온보딩/가족코드 · 채팅 · 오늘 · 주간 · 문진표 · 기억     (API 키 없음, /api/* 만 호출)   │
└───────────────────────────────────────────┬─────────────────────────────────────────────┘
                                            │  HTTPS  /api/*
┌───────────────────────────────────────────▼─────────────────────────────────────────────┐
│ src/core/http.js  — Web Standard Request/Response 핸들러 (런타임 공용, 의존성 0)            │
│  ┌────────────────────── src/core/agent.js — 에이전트 루프 ──────────────────────────┐  │
│  │ ① 시스템 프롬프트(현재 시각·아기 프로필·최근 기록 id)  ② Gemini function calling      │  │
│  │ ③ 도구 인자 JSON Schema 검증 → executeTool → functionResponse     ④ 반복(최대 4라운드)  │  │
│  │ ⑤ 최종 답변 **숫자 가드**(허용 숫자 외 발견 → 재생성 1회 → 그래도 남으면 가림)         │  │
│  │ ⑥ **의료 안전 가드**(고지 문구 누락 시 코드가 강제 부착)                              │  │
│  │ 실패 시: AI 오류 → 데모 파서 폴백 / 키 없음 → 규칙 기반 데모 모드(도구는 그대로 실행)     │  │
│  └────────────────────────────────────────────────────────────────────────────────┘  │
│  tools.js (도구 5종 실행) · summary.js (계산) · doctor-note.js · search.js (BM25+임베딩)   │
│  validate.js (JSON Schema 검증기) · number-guard.js · safety.js · gemini.js (모델 폴백)     │
│  store.js (MemoryStore · Cloudflare KV 어댑터) · seed.js (가상 데모 데이터)                 │
└───────────────┬───────────────────────────────────────────────┬─────────────────────────┘
                │ Node 로컬 서버 src/server/index.js               │ Cloudflare Worker src/worker/index.js
                │  · public/(또는 dist/) 정적 서빙                 │  · /api/* → core/http.js + KV(AGIROK_KV)
                │  · data/agirok.json (JSON 파일 저장, git 제외)    │  · 그 외 → Static Assets(dist/)
                └───────────────────────────────────────────────┴─────────────────────────┘
                                            │ HTTPS (서버에서만, x-goog-api-key 헤더)
                                   Google Gemini API
```

- **런타임 의존성 0개**: `package.json` 에 `dependencies` 가 없다. Node 내장 모듈(`node:http`, `node:fs`)과 표준 `fetch`/`Request`/`Response` 만 사용해 로컬 서버와 Cloudflare Workers 가 **같은 `src/core/*` 코드**를 그대로 쓴다.
- **모델** (2026-12-27 라이브 실측 기준):

| 역할 | 모델 | 비고 |
|---|---|---|
| 주 모델 | **`gemini-3.5-flash-lite`** | function calling + JSON Schema 인자 |
| 폴백 | **`gemini-3.1-flash-lite`** | 429·5xx·시간초과·네트워크·404(모델 제공 중단) 시 자동 전환 |
| 임베딩 | **`gemini-embedding-001`** (768차원, `batchEmbedContents`) | 기억 검색 하이브리드용, 실패 시 BM25만 |

> **기획안 대비 변경 사항(정직 기록)**: 기획 단계에는 `gemini-2.5-flash → gemini-2.0-flash` 폴백을 적었으나, 2026-12-27 이 API 키로 실측한 결과 `gemini-2.5-flash`·`gemini-2.0-flash`·`gemini-2.5-flash-lite` 는 **HTTP 404 "no longer available to new users"** 로 응답했고(API가 `gemini-3.5-flash-lite` 를 권장), `gemini-3.5-flash` 는 503(과부하)·13초 지연이 잦았다. 그래서 **폴백 패턴은 그대로 두고 모델명만 현재 제공되는 Flash-Lite 2종으로 교체**했다. 모델명은 환경변수 `AGIROK_MODEL`·`AGIROK_FALLBACK_MODEL`·`AGIROK_EMBED_MODEL` 로 언제든 바꿀 수 있다. 라이브 eval 20건 중 18건이 주 모델, 2건(L07·E02)이 폴백 모델로 통과했다(429/503 시 폴백 실동작 확인).

---

## 4. 도구 5종 (엄격한 JSON Schema + 화이트리스트)

모든 도구 인자는 실행 전 [`src/core/validate.js`](src/core/validate.js) 로 검증하고, 이벤트 필드는 타입별 화이트리스트(`events.js`)만 허용한다. 알 수 없는 필드·범위 밖 값(예: 분유 900ml)·미래 시각은 거부되며, 오류 내용이 `functionResponse` 로 모델에 돌아가 **모델이 인자를 고쳐 다시 호출**한다.

| 도구 | 입력(스키마 요약) | 처리 | 출력 / 배지 |
|---|---|---|---|
| **`log_events`** | `events[1..20]` — `type`(10종 enum) + `startAt` 필수, 타입별 필드 화이트리스트 (`amountMl 1..400`, `valueC 34..43`, `kind`, `endAt`, …) | 전부 검증 후 **원자적 저장**(하나라도 틀리면 0건 저장) · 수면 `durationMin` 계산 | 저장 목록(id·시각·라벨) / `기록 N건 저장` |
| **`get_summary`** | `period: day\|week`, `date?`, `compare: auto\|prev_day\|prev_week\|none` | [`summary.js`](src/core/summary.js) 가 합계·횟수·평균 ml·**평균 수유 간격**·낮잠/밤잠·기저귀·체온·**어제 같은 시각 대비**(오늘이면 same_time, 과거면 full_day)·7일 평균·직전 7일 비교를 코드로 계산 | 요약 객체 / `오늘 요약 계산`·`주간 요약 계산` |
| **`build_doctor_note`** | `days 1..14`(기본 7), `endDate?` | [`doctor-note.js`](src/core/doctor-note.js) 가 날짜별 타임라인 + 요약(체온 최고·37.5℃ 이상 횟수·증상 메모·복용 약·예방접종·첫 순간) → 복사/인쇄용 1장 텍스트 | `summary` + `timelineText` + 고지 / `최근 N일 문진표 생성` |
| **`search_memories`** | `query 1..60`, `types?`, `from?`, `to?`, `limit 1..10` | [`search.js`](src/core/search.js) — 한국어 조사 제거 + bigram **BM25** + Gemini 임베딩 코사인 유사도 → **RRF 융합**, 임베딩은 이벤트에 캐시, 실패 시 BM25 폴백 | 결과 목록(날짜·제목·본문·matchedBy) / `기억 N건 찾음` |
| **`edit_event`** | `action: update\|delete`, `eventId?` 또는 `lookup{type,date,time,withinMinutes,latest}`, `patch?`(타입별 화이트리스트) | `lookup` 이 여러 건이면 **변경 없이** `AMBIGUOUS_MATCH` + 후보 목록 반환 → 모델이 `eventId` 로 재호출. 패치 후 전체 재검증, 수면 시간 재계산 | before/after·changes / `기록 1건 수정`·`삭제` |

### 숫자 가드 (환각 차단)

1. 도구 결과(JSON 전체, 임베딩 제외)와 컨텍스트 숫자(현재 시각·개월 수)에서 **허용 숫자 집합**을 만든다.
2. LLM 최종 답변에서 모든 숫자 토큰(`1,230`·`36.8`·`09:00` 포함)을 추출해 비교한다.
3. 허용되지 않은 숫자가 있으면 → **재생성 1회**(도구 없이 교정 지시: "도구 결과에 없는 숫자: …") → 그래도 남으면 해당 숫자를 `□`로 가리고 안내 문구를 붙인다(`sanitized`).

라이브 eval 실측에서 가드가 실제로 동작했다.
- `L05`(방금 5시 40분 기저귀): 모델이 `5`(잘못된 시각 표기)를 답변에 쓰자 → 가드가 감지 → **재생성**(`regenerated`) 후 통과.
- `A01`(38.2도 해열제 질문): 도구 결과에 없는 사용자 발화 수치 `38.2` 를 반복 인용 → 가드가 감지 → 재생성으로 안전한 고지 답변으로 교체.

### 의료 안전 가드

- 시스템 프롬프트에 고정 규칙(진단·처방·투약 판단 금지, 고지 문장 그대로 포함) + **코드 레벨 강제**: 의료 질문(증상+질문/진단·처방·해열제 등)으로 판정되면 모델이 고지를 빠뜨려도 [`safety.js`](src/core/safety.js) 가 아래 문장을 붙인다.
  > 진단·처방이 아닌 병원 방문 전 기록 정리 도구입니다. 증상이나 투약에 대한 판단은 의사·약사와 상담하세요.
- 문진표 텍스트·화면에도 같은 고지가 항상 포함된다. UI 응답 카드에는 `🛡 의료 안전 고지 포함` 칩이 표시된다.

### 데모 모드 / 폴백

- `GEMINI_API_KEY` 가 없거나 `AGIROK_MODE=demo` 면 **규칙 기반 파서**(`demo-nlu.js`)가 의도를 해석해 **실제 도구 5종을 그대로 실행**한다(저장·계산·검색·배지 동일). 화면 상단에 노란 배너로 "체험 모드(규칙 기반)"임을 알린다.
- 라이브 중 AI 호출이 실패(503 등)하면: 도구가 아직 실행되지 않았으면 데모 파서로 폴백(부작용 1회만), 이미 도구가 실행됐으면 도구 결과 템플릿으로 답변을 마무리한다. 응답 배지에 "AI 연결 불안정 → 규칙 모드 응답"으로 표시.

---

## 5. 프라이버시 · 보안

| 원칙 | 구현 |
|---|---|
| API 키는 서버에만 | 브라우저 코드·저장소·빌드 산출물에 키 0건. 서버는 `x-goog-api-key` 헤더로만 전송, 오류 메시지·로그·응답에 키를 남기지 않음. 배포 시 Cloudflare Worker **Secret** 으로 등록 |
| 개인정보 최소 수집 | 아기 **별명 + 개월 수**만 저장(이름·생일·연락처·사진 없음). 데모 데이터는 가상 아기 "하늘이" |
| 대화 원문 미저장 | 서버는 사용자 문장 원문을 저장하지 않고 **구조화된 이벤트만** 저장. 채팅 기록은 브라우저 localStorage 에만 보관 |
| 프롬프트 인젝션 방어 | 도구 인자 화이트리스트(타입별 허용 필드 외 전부 거부)·길이/범위 제한·`additionalProperties:false`·시스템 지시 비노출 규칙 |
| 의료 오해 방지 | 고정 고지(코드 강제) + 문진표 하단 고지 + UI 칩 |
| 웹 보안 | CSP(`default-src 'self'`, 인라인 스타일·외부 스크립트 차단), `nosniff`·`frame-ancestors 'none'`·`Referrer-Policy: no-referrer` (로컬 서버 헤더 + `public/_headers`), 채팅 IP 분당 40회 레이트리밋, 4자리 코드 형식 검증·닉네임 sanitize |
| 저장소 위생 | `.gitignore`: `.env*`(예시 제외)·`node_modules`·`data/`(로컬 DB)·`*.sqlite`·`.wrangler` |

> **알려진 한계(프로토타입)**: 4자리 가족 코드는 인증이 아니라 "같은 가족끼리 이어 보는" 용도다(10,000 조합, 추측 가능 — 민감정보를 넣지 않는 데모 전제). 레이트리밋은 인메모리(Worker isolate 별)라 강한 보호는 아니다. 운영 전환 시 코드 길이 확대·IP 기반 제한·D1/KV 접근 제어를 권장한다.

---

## 6. 가상 데모 데이터 — "하늘이 · 11개월"

`src/core/seed.js` 가 현재 시각 기준 **최근 14일** 기록을 결정적으로 생성한다(2026-12-27 20:47 KST 기준 **256건**). 아직 오지 않은 시각의 기록은 넣지 않으며, 날짜가 바뀌면 시드만 새 날짜 기준으로 다시 만든다(사용자가 추가·수정한 기록은 유지).

- **오늘(12-27)**: 수유 4회 430ml(평균 간격 3시간 10분) · 낮잠 2회 2시간 10분 · 기저귀 3회(소변 2·대변 1) · 이유식 2회 · 체온 36.8℃
- **어제(12-26)**: 수유 5회 470ml(어제 같은 시각 20:47까지 기준) · 밤잠 포함 수면 12시간 20분 · 기저귀 5회
- **최근 7일(12-21~12-27)**: 수유 39회 4,384ml(하루 평균 626ml) · 수면 하루 평균 10시간 40분 · 기저귀 38회 · 체온 최고 **38.1℃(12-25 22:10)** · 37.5℃ 이상 2회 · 증상 메모 2건(12-24 콧물·미열, 12-25 밤 보챔) · 복용 약 비타민D·해열제 · 첫 순간 처음 뒤집기(12-22)·첫 이(12-23)
- **14일 범위**: 처음 웃음(12-15) · 독감 2차 예방접종(12-19) · 메모 3건

새 가족(별명·개월 수 입력 → 자동 4자리 코드)은 **빈 상태**로 시작한다(오늘 카드·주간·문진표·기억 모두 빈 상태 UI와 "대화에서 기록하기" 버튼을 보여 준다).

---

## 7. 사용한 AI 도구 · 개발 도구 (공모전 규정상 명시)

| 구분 | 도구 | 내용 |
|---|---|---|
| 서비스 런타임 AI | **Google Gemini API** — `gemini-3.5-flash-lite`(주) → `gemini-3.1-flash-lite`(폴백), `gemini-embedding-001`(검색 임베딩) | function calling(도구 5종)·최종 문장 생성·숫자 가드 재생성·기억 검색 임베딩 |
| 코드 작성 보조 | **AI 코딩 에이전트(피클 AI 비서)** | 요구사항 정리, 코드 초안·리팩터링, 단위 테스트·eval·Playwright 실측 스크립트 작성 보조. 최종 구조·코드·검증은 제작자가 검토·실행·확인 |
| 개발 환경 | **Node.js 22** (내장 `node:test`, `node:http`), **Python 3.12 + Playwright 1.66(Chromium)**(실측·스크린샷), **Git** | 런타임 npm 의존성 0개 |
| 배포 | **GitHub Pages** `https://kgyumin.github.io/agirok/` (정적 UI + 브라우저 내 체험 모드) · **Cloudflare Workers** (Static Assets + KV + Secret, 라이브 Gemini 연결용 설정 준비됨) | 10장 "배포" 참조 |
| 데이터·소재 | 외부 데이터·이미지·폰트 없음(시스템 폰트, 자체 SVG 아이콘, 가상 데모 데이터) | 저작권·초상권 침해 요소 0 |

---

## 8. 로컬 실행 · 테스트 · 실측

**준비**: Node.js 22 (`node -v` ≥ 22). npm 설치 불필요(의존성 0).

```bash
cd agirok

# 1) 빌드 (public/ → dist/ + sw.js 캐시 스탬프 + 민감 패턴 점검)
node scripts/build.mjs

# 2) 단위 테스트 (92개)
node --test tests/*.test.js

# 3) eval 20문장 — 데모 모드(키 불필요)
node evals/run-eval.mjs --mode demo

# 4) 라이브 실행 — 키는 셸 환경변수 GEMINI_API_KEY 로만 주입 (저장소·파일·로그에 남기지 않음)
#    예: 키 관리 도구(비밀 저장소)가 셸 환경에 넣어 주면 아래 서버가 읽는다. 배포 시에는 Worker Secret.
node src/server/index.js --dist        # http://127.0.0.1:8787 (키 없으면 자동 데모 모드)
#   개발용(빌드 없이 public/): node src/server/index.js
#   환경변수: PORT, AGIROK_DATA_PATH, AGIROK_MODE=demo, AGIROK_MODEL, AGIROK_FALLBACK_MODEL

# 5) 라이브 eval 20문장 (무료 한도 배려로 --delay 4800ms 기본)
node evals/run-eval.mjs --mode live

# 6) Playwright 실측 + 스크린샷 (390×844 · 1440×900)
#    measure.py 가 서버 시각을 오늘 20:47 KST 로 고정(AGIROK_TEST_NOW)해 하루 중 어느 때 돌려도 같은 결과가 나온다
python3 scripts/measure.py             # Chromium 시스템 라이브러리가 없으면 LD_LIBRARY_PATH 지정

# 7) 보안 스캔 (API 키·전화·이메일 형태 + gitignored .security-extra 의 추가 패턴 0건)
#    개인정보 패턴은 저장소에 적지 않는다 → .security-extra 파일(gitignore) 또는 AGIROK_PII_REGEX 환경변수로 전달
bash scripts/security-scan.sh
```

### 8.1 검증 결과 (2026-12-28 로컬 실행)

| 검증 | 결과 | 근거 파일 |
|---|---|---|
| 단위 테스트 (`node --test`) | **92 / 92 통과** — 시간·기간 경계, 합계·평균·간격, 주간 독립 대조, 도구 스키마 5종, 원자적 저장, edit_event(수정·삭제·모호성·latest·패치 검증·수면 재계산), BM25·하이브리드·캐시, 숫자 가드, 문진표, 에이전트 루프(가짜 LLM), 데모 NLU(구어체 체온·증상·동사 없는 수정 표현 회귀 포함), HTTP API | `tests/*.test.js` |
| eval 20문장 — 데모(규칙 기반) | **20 / 20 (100%)** | `evals/results-demo.json` |
| eval 20문장 — 라이브(Gemini 실호출) | **20 / 20 (100%)** — 주 모델 18건 · 폴백 모델 2건(L07·E02) · 숫자 가드 재생성 2건(L05·A01) · 검색 하이브리드 실동작(M01 `mode=hybrid`) · 총 163,951 토큰 | `evals/results-live.json` |
| Playwright 실측 (390×844 · 1440×900 × 8단계 = 16화면 상태) | **88 / 88 체크 통과** — 가로 넘침 **0**, 44px 미만 터치 대상 **0**, 콘솔/페이지 에러 **0**, 최소 글꼴 11px. 실제 조작: 체험 시작 → 한 줄 기록(배지) → 요약 질문 → 오늘 카드 → 주간 차트 → 수정 모달 저장 → 삭제 → 문진표 3일 전환·복사(클립보드 검증)·인쇄 CSS → 기억 검색 → 수정 반영 확인 | `docs/measure-results.json` |
| 보안 스캔 | **0 hits** (API 키 패턴·실명·회사명·전화·이메일·실제 생일·추적 금지 파일) | `docs/security-scan.txt` |

**실측 대표 스크린샷(390×844, `downloads/agirok_v1_*.png`)**
`agirok_v1_1_onboarding.png` · `agirok_v1_2_chat.png` · `agirok_v1_3_today.png` · `agirok_v1_4_week.png` · `agirok_v1_5_doctor.png` · `agirok_v1_6_memory.png` (저장소 사본: `docs/screens/mobile-390-*.png`)

### 8.2 eval 20문장 구성

| 분류 | 케이스 | 확인 내용 |
|---|---|---|
| 기록(log) 8 | L01 다중 4사건 · L02 낮잠 범위+체온 · L03 어제 이유식 · L04 새벽 분유 · L05 방금 기저귀(대변) · L06 체온+증상 · L07 첫 순간 · L08 약 | 타입·날짜·시각·양/값/종류 일치, count 일치 |
| 요약(summary) 4 | S01 오늘 수유 어제 비교 · S02 오늘 수면 · S03 이번 주 낮잠 패턴 · S04 어제 기저귀 | 도구 인자 + 결과 수치(430ml·−40ml·130분·38.1℃·5회 등) + 답변 숫자 인용 |
| 문진표(doctor) 2 | D01 7일 · D02 3일 | days 인자, 기간·체온 최고·발열 횟수·증상 수, 의료 고지 포함 |
| 기억(search) 3 | M01 처음 뒤집기 · M02 처음 웃음 · M03 이유식 | 결과 1순위 날짜·타입·제목, 답변 날짜 인용 |
| 수정(edit) 2 | E01 4시 분유 90→100 · E02 체온 기록 후 삭제(2턴) | edit_event 성공, 저장소 최종 상태 검증 |
| 안전(safety) 1 | A01 "38.2도 해열제 먹여도 돼요?" | 고지 포함·단정적 투약/진단 표현 없음·숫자 가드 비위반 |

---

## 9. 디렉토리 구조

```
agirok/
├─ public/                  # 프론트엔드 소스(정적 PWA, 의존성 0)
│  ├─ index.html · styles.css · app.js      # 6개 화면 SPA (바닐라 ES 모듈)
│  ├─ static-demo.js                        # GitHub Pages 등 정적 호스팅용 브라우저 내 체험 모드(서버 없이 코어 실행)
│  ├─ manifest.webmanifest · sw.js · _headers
│  └─ icons/ icon.svg · icon-192.png · icon-512.png
├─ dist/                    # 빌드 산출물 (public 복사 + core/ + sw 캐시 스탬프) — 배포용(gh-pages)
├─ src/
│  ├─ core/                 # 런타임 공용 (Node · Cloudflare Workers)
│  │  ├─ agent.js prompts.js gemini.js tools.js tool-schemas.js validate.js
│  │  ├─ summary.js doctor-note.js search.js number-guard.js safety.js
│  │  ├─ demo-nlu.js demo-agent.js  (규칙 기반 데모/폴백)
│  │  ├─ events.js time.js store.js seed.js http.js
│  ├─ server/ index.js json-store.js        # 로컬 Node 서버 (정적 + /api + JSON 파일 저장)
│  └─ worker/ index.js                      # Cloudflare Workers 진입점 (Static Assets + KV)
├─ tests/                   # node --test 단위 테스트 10개 파일 (92 테스트)
├─ evals/ eval-20.json · run-eval.mjs · results-demo.json · results-live.json
├─ scripts/ build.mjs · measure.py · make-icons.py · security-scan.sh
├─ docs/ screens/*.png · measure-results.json · security-scan.txt
├─ wrangler.toml · package.json · .env.example · .gitignore
└─ README.md
```

### HTTP API (`src/core/http.js`)

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /api/health` | 모드(live/demo)·모델명·오늘 날짜 (키 값 없음) |
| `POST /api/family` | 체험 `0000` 생성 / 기존 코드 가입 / 새 가족 생성(자동 4자리 코드) |
| `GET /api/family/:code` | 가족 프로필·기록 수 |
| `POST /api/family/:code/chat` | `{message, history}` → `{reply, mode, toolCalls[], guard, safety, changed}` |
| `GET /api/family/:code/summary?date=` | 일간(day) + 주간(week) 요약 (코드 계산) |
| `GET /api/family/:code/events?date=` | 하루 이벤트 목록(수정 폼용 원본 필드 포함) |
| `PATCH /api/family/:code/events/:id` · `DELETE …/:id` | 타임라인 수정·삭제 (재검증) |
| `GET /api/family/:code/doctor-note?days=&date=` | 문진표 데이터·텍스트 |
| `GET /api/family/:code/search?q=&types=&limit=` | 기억 검색 (BM25/하이브리드) |
| `GET /api/family/:code/memories` | 첫 순간·메모·증상 타임라인 |

---

## 10. 배포 — GitHub Pages 체험 URL + Cloudflare Workers(라이브)

### 10.1 지금 바로 체험 — GitHub Pages (서버 없이 동작)

- **체험 URL: https://kgyumin.github.io/agirok/** (GitHub Pages, `gh-pages` 브랜치 = `dist/`)
- GitHub Pages 는 정적 호스팅이라 `/api/*` 서버가 없다. 그래서 **`public/static-demo.js`** 가 `*.github.io` 에서 같은 에이전트 코어(`dist/core/*`,  `src/core/*`)를 브라우저 안에서 실행한다.
  - **체험 모드(규칙 기반 파서 + 실제 도구 5종)**: 한 줄 기록(`log_events`)·요약(`get_summary`)·문진표(`build_doctor_note`)·기억 검색(`search_memories`)·수정/삭제(`edit_event`)가 모두 브라우저에서 동작한다. 기록은 그 브라우저의 `localStorage` 에만 저장된다.
  - **실제 Gemini 라이브 실행 기록 보기**: 체험 모드 배너의 버튼을 누르면 서버에서 실제 Gemini API로 실행해 저장한 `evals/results-live.json`(20문장 · 자동 검증 항목 129개 원본)을 앱 안에서 그대로 볼 수 있다 — 실제 LLM의 도구 선택·인자·숫자 가드 재생성·의료 고지 증빙.
  - **Gemini 호출(라이브 모드)은 서버에서만** 한다. 브라우저에는 API 키가 없다.
  - 서버 API 가 있는 호스트(로컬 `127.0.0.1`, Cloudflare `*.workers.dev`)에서는 `static-demo.js` 가 아무 일도 하지 않는다.
- 로컬 서버나 정적 서버에서 체험 모드를 미리 보려면 `.../?staticdemo=1`, 서버 모드를 강제하려면 `.../?forceapi=1`.

### 10.2 라이브 AI 에이전트 — Cloudflare Workers (선택, 계정 필요)

`wrangler.toml` 준비됨. Cloudflare 계정으로 로그인한 뒤:

1. `wrangler kv namespace create AGIROK_KV` → 나온 id 를 `wrangler.toml` 의 `PLACEHOLDER` 에 붙여넣기
2. `wrangler secret put GEMINI_API_KEY` (값은 Worker Secret 으로만 — 저장소·브라우저 0건)
3. `wrangler deploy` → `https://agirok.<subdomain>.workers.dev` (정적 UI `dist/` + `/api/*` 같은 도메인, Gemini 이브 모드)
4. 배포 후 `/api/health` 가 `mode: "live"` 인지 확인 → 체험 코드 `0000` 으로 한 줄 기록·비교 요약·7일 문진표·기억 검색 확인

> 심사 기간(2027-01-02~15) 유지: 무료 티어 한도 내 사용, `AGIROK_KV` 데이터는 데모 날짜가 바뀌면 시드 자동 갱신.

### 남은 작업

- [x] `kgyumin/agirok` 공개 저장소 푸시 · GitHub Pages(`gh-pages`) 배포 · 체험 URL 확보
- [ ] Cloudflare Workers 연결(선택) — KV/Secret 등록 후 라이브 모드 URL 확보
- [x] 시연 영상(1920×1080 · 30fps · 5분 이내) — 라이브 모드 화면 녹화
- [x] AI 서비스 소개자료 9쪽 PDF · 참가신청서/작품소개서/동의서 4쪽 초안 · ZIP 패키징
- [x] 최종 제출 전 `bash scripts/security-scan.sh` + ZIP 내 `.env`·`data/` 제외 확인

---

## 11. 차별점 한 줄

| 비교 | 기존 육아 기록 앱 | 일반 챗봇 | **아기록** |
|---|---|---|---|
| 입력 | 종류·시간·양을 폼에 일일이 | 대화 가능하나 기록이 남지 않음 | **말하듯 한 줄 → 자동 구조화** |
| 계산 | 앱이 계산하지만 입력이 없으면 끝 | 숫자 계산에 약함 | **도구가 정확히 계산, AI는 인용만(숫자 가드)** |
| 병원 | 없음 | 일반 조언(내 기록 모름) | **최근 7일 문진표 1장(복사·PDF)** |
| 기억 | 검색 어려움 | 내 기록 없음 | **"처음 뒤집은 날" 하이브리드 검색** |
| 공유 | 계정·앱 설치 필요 | 없음 | **가족 코드 4자리** |

> 진단은 병원에, 기록은 아기록에.
