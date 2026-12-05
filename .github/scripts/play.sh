#!/usr/bin/env bash
# Google Play Developer API (Android Publisher v3) with the service account in
# PLAY_SERVICE_ACCOUNT_JSON. Only bash, curl, jq and openssl (all on GitHub's runners).
#   play.sh status   tracks and their releases, and the store listing languages (changes nothing)
#   play.sh listing  the store listing from apps/android/play: for each listings/<language>/,
#                    title.txt, short-description.txt and full-description.txt, and from images/,
#                    icon.png and <language>/feature.png and phone-N.png (replacing what was there),
#                    and details.json (default language, contact email and website)
#   play.sh internal <file.aab> <versionName>
#                    uploads the bundle and rolls it out to the internal testing track, with the
#                    notes in release-notes/<language>.txt
set -euo pipefail
PACKAGE="${PLAY_PACKAGE:-app.videocat.android}"
API="https://androidpublisher.googleapis.com/androidpublisher/v3/applications/$PACKAGE"
UPLOAD="https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/$PACKAGE"
PLAY_DIR="${PLAY_DIR:-apps/android/play}"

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

# A JSON body, or an image file to the upload endpoint.
send() {
  local method="$1" url="$2" kind="$3" payload="$4" out status
  out="$(mktemp)"
  if [ "$kind" = json ]; then
    status="$(curl -sS -o "$out" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $ACCESS_TOKEN" -H "Content-Type: application/json" --data "$payload" "$url")"
  elif [ "$kind" = bundle ]; then
    status="$(curl -sS -o "$out" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $ACCESS_TOKEN" -H "Content-Type: application/octet-stream" --data-binary "@$payload" "$url")"
  else
    status="$(curl -sS -o "$out" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $ACCESS_TOKEN" -H "Content-Type: image/png" --data-binary "@$payload" "$url")"
  fi
  if [ "$status" -ge 400 ]; then
    echo "::error::$method ${url#https://androidpublisher.googleapis.com} → HTTP $status: $(jq -r '.error.message // .' "$out" 2>/dev/null | head -c 500)" >&2
    rm -f "$out"
    return 1
  fi
  cat "$out"
  rm -f "$out"
}

upload_image() {
  local edit="$1" language="$2" type="$3" file="$4"
  send POST "$UPLOAD/edits/$edit/listings/$language/$type?uploadType=media" image "$file" >/dev/null
  echo "  $type ← ${file#"$PLAY_DIR"/}"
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
  listing)
    edit="$(call POST /edits | jq -r .id)"
    committed=""
    trap '[ -n "$committed" ] || call DELETE "/edits/$edit" >/dev/null || true' EXIT
    for dir in "$PLAY_DIR"/listings/*/; do
      language="$(basename "$dir")"
      body="$(jq -n --arg language "$language" \
        --rawfile title "$dir/title.txt" --rawfile short "$dir/short-description.txt" --rawfile full "$dir/full-description.txt" \
        '{language: $language, title: ($title | rtrimstr("\n")), shortDescription: ($short | rtrimstr("\n")), fullDescription: ($full | rtrimstr("\n"))}')"
      send PUT "$API/edits/$edit/listings/$language" json "$body" >/dev/null
      echo "Listing $language: $(jq -r .title <<<"$body")"
      for type in icon featureGraphic phoneScreenshots; do
        call DELETE "/edits/$edit/listings/$language/$type" >/dev/null
      done
      upload_image "$edit" "$language" icon "$PLAY_DIR/images/icon.png"
      upload_image "$edit" "$language" featureGraphic "$PLAY_DIR/images/$language/feature.png"
      for shot in $(ls "$PLAY_DIR/images/$language"/phone-*.png | sort -V); do
        upload_image "$edit" "$language" phoneScreenshots "$shot"
      done
    done
    send PUT "$API/edits/$edit/details" json "$(jq -c . "$PLAY_DIR/details.json")" >/dev/null
    echo "Details: $(jq -r '"\(.contactEmail) · \(.contactWebsite) · default \(.defaultLanguage)"' "$PLAY_DIR/details.json")"
    call POST "/edits/$edit:commit" >/dev/null
    committed=1
    echo "Committed."
    ;;
  internal)
    aab="${2:?usage: play.sh internal <file.aab> <versionName>}"
    name="${3:?usage: play.sh internal <file.aab> <versionName>}"
    edit="$(call POST /edits | jq -r .id)"
    committed=""
    trap '[ -n "$committed" ] || call DELETE "/edits/$edit" >/dev/null || true' EXIT
    code="$(send POST "$UPLOAD/edits/$edit/bundles?uploadType=media" bundle "$aab" | jq -r .versionCode)"
    echo "Bundle uploaded: versionCode $code"
    notes="$(for file in "$PLAY_DIR"/release-notes/*.txt; do
      jq -n --arg language "$(basename "$file" .txt)" --rawfile text "$file" '{language: $language, text: ($text | rtrimstr("\n"))}'
    done | jq -s .)"
    release() {
      jq -cn --arg name "$name" --arg code "$code" --arg status "$1" --argjson notes "$notes" \
        '{track: "internal", releases: [{name: $name, versionCodes: [$code], status: $status, releaseNotes: $notes}]}'
    }
    # An app that was never rolled out anywhere only takes draft releases: then it waits in Play
    # Console for «Roll out».
    if send PUT "$API/edits/$edit/tracks/internal" json "$(release completed)" >/dev/null; then
      echo "Internal testing: $name rolled out."
    else
      send PUT "$API/edits/$edit/tracks/internal" json "$(release draft)" >/dev/null
      echo "::warning::Internal testing: $name saved as a draft; roll it out in Play Console."
    fi
    call POST "/edits/$edit:commit" >/dev/null
    committed=1
    echo "Committed."
    ;;
  *) echo "Unknown command: $1" >&2; exit 2 ;;
esac
