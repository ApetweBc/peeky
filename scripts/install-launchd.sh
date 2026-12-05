#!/bin/sh
set -eu

PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
LABEL="com.peeky.bridge"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
TEMPLATE="$PROJECT_DIR/deploy/launchd/$LABEL.plist.template"
DOMAIN="gui/$(id -u)"

mkdir -p "$PLIST_DIR" "$PROJECT_DIR/logs" "$PROJECT_DIR/data"
chmod 700 "$PROJECT_DIR/logs" "$PROJECT_DIR/data"
chmod 600 "$PROJECT_DIR"/logs/*.log "$PROJECT_DIR"/data/*.sqlite* 2>/dev/null || true
if [ -f "$PROJECT_DIR/.env" ]; then chmod 600 "$PROJECT_DIR/.env"; fi
if [ -f "$PROJECT_DIR/sessions.json" ]; then chmod 600 "$PROJECT_DIR/sessions.json"; fi

if [ "${1:-install}" = "uninstall" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  exit 0
fi

NODE_BIN=$(command -v node || true)
if [ -z "$NODE_BIN" ]; then
  printf '%s\n' "node was not found on PATH" >&2
  exit 1
fi

npm --prefix "$PROJECT_DIR" run build

sed \
  -e "s|__PEEKY_DIR__|$PROJECT_DIR|g" \
  -e "s|__NODE_BIN__|$NODE_BIN|g" \
  "$TEMPLATE" > "$PLIST_PATH"

plutil -lint "$PLIST_PATH"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
launchctl kickstart -k "$DOMAIN/$LABEL"
printf '%s\n' "Peeky launch agent installed: $PLIST_PATH"
