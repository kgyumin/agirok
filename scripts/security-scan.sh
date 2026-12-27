#!/usr/bin/env bash
# 아기록 제출 전 보안 스캔 — 저장소 전체에서 API 키·개인정보 패턴 0건 확인
# 사용: bash scripts/security-scan.sh            (결과를 docs/security-scan.txt 에도 저장)
#
# 개인정보(실명·회사명·전화·이메일·실제 생일) 패턴은 저장소에 적지 않는다.
#   - 환경변수 AGIROK_PII_REGEX="정규식" 으로 전달하거나
#   - 저장소 루트의 .security-extra 파일(.gitignore 등록)에 한 줄로 두면 함께 검사한다.
#   (없으면 일반 패턴 — 전화번호 형태·이메일 주소 형태 — 만 검사)
set -u
cd "$(dirname "$0")/.."
OUT="docs/security-scan.txt"
EXCLUDE=(--exclude-dir=.git --exclude-dir=node_modules --exclude-dir=data --exclude-dir=.wrangler --exclude-dir=__pycache__ --exclude=security-scan.txt --exclude=security-scan.sh --exclude=.security-extra)

# 1) API 키·시크릿 패턴
KEYS='AIza[0-9A-Za-z_-]{35}|GEMINI_API_KEY[[:space:]]*=[[:space:]]*[^[:space:]#]|sk-[A-Za-z0-9]{20,}|Bearer[[:space:]]+[A-Za-z0-9._-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
# 2) 개인정보 일반 패턴 + (선택) 저장소 밖에서 전달한 패턴
PII_GENERIC='0[0-9]{2}-[0-9]{3,4}-[0-9]{4}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
EXTRA_FILE="${AGIROK_PII_FILE:-.security-extra}"
EXTRA=""
if [ -f "$EXTRA_FILE" ]; then EXTRA="$(grep -v '^[[:space:]]*$' "$EXTRA_FILE" | paste -sd'|' -)"; fi
PII="$PII_GENERIC"
[ -n "${AGIROK_PII_REGEX:-}" ] && PII="$PII|${AGIROK_PII_REGEX}"
[ -n "$EXTRA" ] && PII="$PII|${EXTRA}"

{
  echo "[아기록 보안 스캔] $(date '+%Y-%m-%d %H:%M:%S %Z')"
  echo "대상: $(pwd) (제외: .git node_modules data)"
  echo "추가 개인정보 패턴 적용: $([ -n "${AGIROK_PII_REGEX:-}${EXTRA}" ] && echo yes || echo no) (패턴 내용은 기록하지 않음)"
  echo
  echo "== 1. API 키·시크릿 패턴 =="
  if grep -rEnI "${EXCLUDE[@]}" "$KEYS" . ; then echo "→ HIT (수정 필요)"; else echo "0 hits"; fi
  echo
  echo "== 2. 개인정보 패턴 (전화·이메일 형태 + 전달된 추가 패턴) =="
  if grep -rEnI "${EXCLUDE[@]}" "$PII" . ; then echo "→ HIT (수정 필요)"; else echo "0 hits"; fi
  echo
  echo "== 3. 가상 데모 아기('하늘이') 사용 확인 =="
  echo "하늘이 언급 파일 수: $(grep -rIlI "${EXCLUDE[@]}" '하늘이' . | wc -l)"
  echo
  echo "== 4. .env·로컬 DB 가 Git 추적에 없는지 =="
  # .env.example 은 값 없는 형식 예시이므로 제외(실제 .env/.env.* 는 금지)
  git ls-files | grep -E '(^|/)\.env($|\.)|(^|/)data/|\.sqlite|\.db$' | grep -vE '(^|/)\.env\.example$' && echo "→ HIT (추적 제외 필요)" || echo "0 tracked"
} > "$OUT" 2>&1

cat "$OUT"
if grep -q "→ HIT" "$OUT"; then
  echo
  echo "보안 스캔 실패 — 위 HIT 항목을 수정한 뒤 다시 실행하세요."
  exit 1
fi
echo
echo "보안 스캔 통과 (0 hits) — 결과: $OUT"
