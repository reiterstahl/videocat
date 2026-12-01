#!/usr/bin/env bash
# Google Play Developer API (Android Publisher v3) with the service account in
# PLAY_SERVICE_ACCOUNT_JSON. Only bash, curl, jq and openssl (all on GitHub's runners).
#   play.sh status   tracks and their releases, and the store listing languages (changes nothing)
set -euo pipefail
PACKAGE="${PLAY_PACKAGE:-app.videocat.android}"
API="https://androidpublisher.googleapis.com/androidpublisher/v3/applications/$PACKAGE"

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

token() {
  local work email header payload now unsigned signature
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' RETURN
  printf '%s' "$PLAY_SERVICE_ACCOUNT_JSON" > "$work/key.json"
  email="$(jq -r .client_email "$work/key.json")"
  jq -r .private_key "$work/key.json" > "$work/key.pem"
  now="$(date +%s)"
  header="$(printf '{"alg":"RS256","typ":"JWT"}' | b64url)"
  payload="$(jq -cn --arg iss "$email" --argjson now "$now" \
    '{iss:$iss, scope:"https://www.googleapis.com/auth/androidpublisher", aud:"https://oauth2.googleapis.com/token", iat:$now, exp:($now+3600)}' | b64url)"
  unsigned="$header.$payload"
  signature="$(printf '%s' "$unsigned" | openssl dgst -sha256 -sign "$work/key.pem" | b64url)"
  curl -fsS -X POST https://oauth2.googleapis.com/token \
    -d grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer -d "assertion=$unsigned.$signature" | jq -r .access_token
}

call() {
  local method="$1" path="$2" out status
  out="$(mktemp)"
  status="$(curl -sS -o "$out" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $ACCESS_TOKEN" "$API$path")"
  if [ "$status" -ge 400 ]; then
    echo "::error::$method $path → HTTP $status: $(jq -r '.error.message // .' "$out" 2>/dev/null | head -c 500)" >&2
    rm -f "$out"
    return 1
  fi
  cat "$out"
  rm -f "$out"
}

ACCESS_TOKEN="$(token)"
echo "::add-mask::$ACCESS_TOKEN"
echo "Service account: $(printf '%s' "$PLAY_SERVICE_ACCOUNT_JSON" | jq -r .client_email)"

case "${1:-status}" in
  status)
    edit="$(call POST /edits | jq -r .id)"
    trap 'call DELETE "/edits/$edit" >/dev/null || true' EXIT
    echo "Package: $PACKAGE (read-only edit, discarded at the end)"
    call GET "/edits/$edit/tracks" | jq -r '.tracks[] | "Track \(.track): " + ((.releases // []) | map("\(.name // "-") [\(.status)] versionCodes \(.versionCodes // [] | join(","))") | join(" | ") | if . == "" then "(empty)" else . end)'
    call GET "/edits/$edit/listings" | jq -r '"Store listings: " + ((.listings // []) | map(.language) | join(", ") | if . == "" then "(none yet)" else . end)'
    call GET "/edits/$edit/bundles" | jq -r '"Bundles: " + ((.bundles // []) | map("versionCode \(.versionCode) sha256 \(.sha256[0:16])…") | join(", "))'
    ;;
  *) echo "Unknown command: $1" >&2; exit 2 ;;
esac
