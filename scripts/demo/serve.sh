#!/usr/bin/env sh
# Scratch OpenCode server for the demo recording: isolated XDG dirs, so the
# real ~/.local/share/opencode data is never touched.
#   sh scripts/demo/serve.sh
set -eu

DATA=/tmp/opencode/oc-data
CFG=/tmp/opencode/oc-config
mkdir -p "$DATA" "$CFG" /tmp/opencode/demo-project

pkill -f 'opencode serve --port 4097' 2>/dev/null || true
sleep 1

cd /tmp/opencode/demo-project
XDG_DATA_HOME="$DATA" XDG_CONFIG_HOME="$CFG" \
  opencode serve --port 4097 --hostname 127.0.0.1 >/tmp/opencode/serve.log 2>&1 &

sleep 6
PW=$(sed -n 's/.*password \([A-Za-z0-9_-]*\).*/\1/p' /tmp/opencode/serve.log | tail -1)
if [ -z "$PW" ]; then echo "server did not start — see /tmp/opencode/serve.log"; exit 1; fi
printf '%s' "$PW" >/tmp/opencode/ocpw
echo "server on http://127.0.0.1:4097 (password → /tmp/opencode/ocpw)"
