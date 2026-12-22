#!/bin/sh
# Lets the EGEN Core embed Mattermost in an iframe. Runs at container start (nginx image: /docker-entrypoint.d).
#
#   EGEN_FRAME_ANCESTORS  Shell origin(s) allowed to frame the app (space or comma separated; https, or http on
#                         localhost). Unset: nothing changes and Mattermost refuses to be framed, as before.
#                         The Mattermost server must get the same origins (ServiceSettings.FrameAncestors,
#                         MM_SERVICESETTINGS_FRAMEANCESTORS): it is what puts them in its Content-Security-Policy.
#   EGEN_PUBLIC_URL       Public URL of this app (https, or http on localhost): published in /egen-config.json.
#   EGEN_APP_VERSION      Version written in that declaration (default 1.0.0).
#
# Paths are overridable so the script can be tested outside a container.
set -eu

OUT_DIR="${EGEN_OUT_DIR:-/usr/share/nginx/egen}"
SNIPPET="${EGEN_EMBED_SNIPPET:-/etc/nginx/snippets/egen-embed.conf}"
TEMPLATE="${EGEN_CONFIG_TEMPLATE:-/usr/share/egen/egen-config.json.template}"

log() { echo "egen-embed: $*"; }

# https, http on localhost, or http on the egen.com LAN domain; no credentials, no path: an origin and nothing else.
is_origin() {
  case "$1" in
    https://*) ;;
    http://localhost|http://localhost:*|http://127.0.0.1|http://127.0.0.1:*|'http://[::1]'|'http://[::1]:'*) ;;
    http://egen.com|http://egen.com:*|http://*.egen.com|http://*.egen.com:*) ;;
    *) return 1 ;;
  esac
  printf '%s' "$1" | grep -Eq '^https?://(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:[0-9]+)?$'
}

[ -n "${EGEN_FRAME_ANCESTORS:-}" ] || exit 0

origins=""
json_origins=""
for item in $(printf '%s' "$EGEN_FRAME_ANCESTORS" | tr ',' ' '); do
  if is_origin "$item"; then
    origins="${origins:+$origins }$item"
    json_origins="${json_origins:+$json_origins,}\"$item\""
  else
    log "ignoring invalid origin in EGEN_FRAME_ANCESTORS: $item"
  fi
done

if [ -z "$origins" ]; then
  log "EGEN_FRAME_ANCESTORS has no valid origin: Mattermost stays unframable"
  exit 0
fi

mkdir -p "$OUT_DIR"
# Mattermost sends X-Frame-Options: SAMEORIGIN next to its CSP frame-ancestors. The CSP (fed by FrameAncestors) is
# the policy that names the Core; the old header cannot name several origins and would contradict it on old browsers.
printf 'proxy_hide_header X-Frame-Options;\n' > "$SNIPPET"
printf '{"hostOrigins":[%s]}\n' "$json_origins" > "$OUT_DIR/egen-host-origins.json"
log "framing allowed for: $origins (set the same in Mattermost's FrameAncestors)"

if [ -n "${EGEN_PUBLIC_URL:-}" ]; then
  public_url="${EGEN_PUBLIC_URL%/}"
  if is_origin "$public_url"; then
    sed "s|@EGEN_PUBLIC_URL@|$public_url|; s|@EGEN_APP_VERSION@|${EGEN_APP_VERSION:-1.0.0}|" "$TEMPLATE" > "$OUT_DIR/egen-config.json"
    log "declaration published at $public_url/egen-config.json"
  else
    log "EGEN_PUBLIC_URL is not a valid origin: /egen-config.json not published"
  fi
else
  log "EGEN_PUBLIC_URL unset: /egen-config.json not published"
fi
