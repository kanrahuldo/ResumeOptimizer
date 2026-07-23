#!/usr/bin/env bash
# End-to-end smoke test for v1 external API.
#
# Usage:
#   export RO_BASE_URL=http://localhost:3000
#   export RO_EMAIL=you@example.com
#   export RO_PASSWORD='yourpassword'
#   ./scripts/smoke-test-v1-api.sh
#
# Optional:
#   export RO_JOB_DESCRIPTION='...'   # defaults to a sample JD
#   export RO_SKIP_PDF=1              # skip PDF step (no AI/GitHub/Tectonic needed for auth+screen)

set -euo pipefail

BASE_URL="${RO_BASE_URL:-http://localhost:3000}"
EMAIL="${RO_EMAIL:?Set RO_EMAIL}"
PASSWORD="${RO_PASSWORD:?Set RO_PASSWORD}"
TAILORING_MODEL="${RO_MODEL:-deepseek-chat}"
SCREENING_MODEL="${RO_SCREENING_MODEL:-deepseek-chat}"
JOB_DESCRIPTION="${RO_JOB_DESCRIPTION:-Senior Backend Engineer

Required:
- 5+ years Python
- Kubernetes
- PostgreSQL

Nice to have:
- GraphQL
- Redis}"

echo "==> 1. Login (JWT)"
LOGIN_RESP=$(curl -sS -w "\n__HTTP__:%{http_code}" \
  -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")

LOGIN_HTTP=$(echo "$LOGIN_RESP" | sed -n 's/^__HTTP__://p')
LOGIN_BODY=$(echo "$LOGIN_RESP" | sed '/^__HTTP__:/d')

echo "HTTP $LOGIN_HTTP"
echo "$LOGIN_BODY" | head -c 500
echo

if [[ "$LOGIN_HTTP" != "200" ]]; then
  echo "Login failed."
  exit 1
fi

TOKEN=$(echo "$LOGIN_BODY" | python3 -c "import json,sys; print(json.load(sys.stdin)['data']['token'])" 2>/dev/null || true)
if [[ -z "$TOKEN" ]]; then
  echo "Could not parse token from login response."
  exit 1
fi
echo "Token acquired (${#TOKEN} chars)"

echo
echo "==> 2. Tailoring screening (standalone)"
SCREEN_RESP=$(curl -sS -w "\n__HTTP__:%{http_code}" \
  -X POST "$BASE_URL/api/v1/resume/tailoring-required" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"jobDescription\":$(python3 -c "import json,os; print(json.dumps(os.environ.get('RO_JOB_DESCRIPTION','$JOB_DESCRIPTION')))"),\"screeningModel\":\"$SCREENING_MODEL\"}")

SCREEN_HTTP=$(echo "$SCREEN_RESP" | sed -n 's/^__HTTP__://p')
SCREEN_BODY=$(echo "$SCREEN_RESP" | sed '/^__HTTP__:/d')
echo "HTTP $SCREEN_HTTP"
echo "$SCREEN_BODY"
echo

if [[ "$SCREEN_HTTP" != "200" ]]; then
  echo "Screening failed."
  exit 1
fi

if [[ "${RO_SKIP_PDF:-}" == "1" ]]; then
  echo "RO_SKIP_PDF=1 — skipping PDF generation."
  exit 0
fi

echo "==> 3. PDF endpoint (checkTailoring=true, one-call flow)"
OUT_FILE="${RO_OUTPUT_PDF:-/tmp/resume-optimizer-smoke.pdf}"
PDF_RESP=$(curl -sS -D /tmp/ro-pdf-headers.txt -w "\n__HTTP__:%{http_code}" \
  -X POST "$BASE_URL/api/v1/resume/pdf" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -o "$OUT_FILE.body" \
  -d "{\"jobDescription\":$(python3 -c "import json,os; print(json.dumps(os.environ.get('RO_JOB_DESCRIPTION','$JOB_DESCRIPTION')))"),\"checkTailoring\":true,\"jobTitle\":\"Backend Engineer\",\"company\":\"Acme\",\"model\":\"$TAILORING_MODEL\",\"screeningModel\":\"$SCREENING_MODEL\"}")

PDF_HTTP=$(echo "$PDF_RESP" | sed -n 's/^__HTTP__://p')
CONTENT_TYPE=$(grep -i '^content-type:' /tmp/ro-pdf-headers.txt | head -1 | tr -d '\r')

echo "HTTP $PDF_HTTP"
echo "Content-Type: $CONTENT_TYPE"
grep -i '^x-' /tmp/ro-pdf-headers.txt | tr -d '\r' || true

if echo "$CONTENT_TYPE" | grep -qi 'application/json'; then
  echo "Response body (JSON — tailoring not required):"
  cat "$OUT_FILE.body"
  rm -f "$OUT_FILE.body"
elif echo "$CONTENT_TYPE" | grep -qi 'application/pdf'; then
  mv "$OUT_FILE.body" "$OUT_FILE"
  echo "PDF saved to $OUT_FILE ($(wc -c < "$OUT_FILE") bytes)"
  file "$OUT_FILE" || true
else
  echo "Unexpected response:"
  head -c 500 "$OUT_FILE.body"
  exit 1
fi

echo
echo "Smoke test complete."
