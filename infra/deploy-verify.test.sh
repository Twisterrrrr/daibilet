#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOCK_DIR="$(mktemp -d)"
trap 'rm -f "$MOCK_DIR/ssh" "$MOCK_DIR/curl" "$MOCK_DIR/result" "$MOCK_DIR/invalid" "$MOCK_DIR/css403"; rmdir "$MOCK_DIR"' EXIT
SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
CSS_PATH='/_next/static/css/2d25099a6f562af2.css'
export SHA CSS_PATH MOCK_DIR

cat > "$MOCK_DIR/ssh" <<'MOCK'
#!/usr/bin/env bash
printf 'build-id\n%s\n%s\n' "$SHA" "$SHA"
MOCK
cat > "$MOCK_DIR/curl" <<'MOCK'
#!/usr/bin/env bash
out=''
fmt=''
args=("$@")
url="${args[${#args[@]}-1]}"
i=0
while (( i < ${#args[@]} )); do
  case "${args[$i]}" in
    -o) out="${args[$((i+1))]}"; i=$((i+2)) ;;
    -w) fmt="${args[$((i+1))]}"; i=$((i+2)) ;;
    *) i=$((i+1)) ;;
  esac
done
code=200
ctype='text/html'
if [[ "$url" == "https://daibilet.ru/?deploy=$SHA" ]]; then
  printf '<link rel="stylesheet" href="%s">home' "$CSS_PATH" > "$out"
elif [[ "$url" == "https://daibilet.ru/venues/klub-alekseya-kozlova?deploy=$SHA" ]]; then
  printf 'data-venue-cta-kind' > "$out"
elif [[ "$url" == "https://daibilet.ru${CSS_PATH}" ]]; then
  code="${MOCK_CSS_CODE:-200}"
  if [[ "$code" == '200' ]]; then
    ctype='text/css'
    if [[ -n "$out" && "$out" != '/dev/null' ]]; then printf 'body{}' > "$out"; fi
  fi
else
  exit 2
fi
if [[ "$fmt" == *content_type* ]]; then
  printf '%s %s' "$code" "$ctype"
else
  printf '%s' "$code"
fi
MOCK
chmod +x "$MOCK_DIR/ssh" "$MOCK_DIR/curl"
export PATH="$MOCK_DIR:$PATH"

bash "$ROOT/infra/deploy-verify.sh" "$SHA" data-venue-cta-kind > "$MOCK_DIR/result"
grep -q 'PASS: deploy verified' "$MOCK_DIR/result"
grep -q "PASS: stylesheet ${CSS_PATH} served as 200 text/css" "$MOCK_DIR/result"
if bash "$ROOT/infra/deploy-verify.sh" "$SHA" data-venue-cta-kind 'https://example.com/venues/test' > "$MOCK_DIR/invalid" 2>&1; then
  echo 'FAIL: foreign marker URL was accepted' >&2
  exit 1
fi
grep -q 'marker_url must be a daibilet.ru path' "$MOCK_DIR/invalid"
if MOCK_CSS_CODE=403 bash "$ROOT/infra/deploy-verify.sh" "$SHA" data-venue-cta-kind > "$MOCK_DIR/css403" 2>&1; then
  echo 'FAIL: 403 stylesheet was accepted' >&2
  exit 1
fi
grep -q 'expected 200 text/css' "$MOCK_DIR/css403"
echo 'PASS: marker is read from the venue page and foreign URLs are rejected; stylesheet 403 fails verify'
