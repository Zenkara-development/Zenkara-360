#!/usr/bin/env bash
# Forced command for the `deploy` user's SSH key (see deploy/AUTO-DEPLOY.md).
#
# Whatever the client asks to run, sshd runs THIS instead. It reads one
# release tarball from stdin and hands it to the release script — the key
# cannot open a shell, forward ports or run anything else.
#
#   GitHub Actions:  ssh deploy@server < release.tar.gz
set -euo pipefail
MAX_BYTES=$((200 * 1024 * 1024))

TMP=$(mktemp /tmp/zenkara360-incoming.XXXXXX.tar.gz)
trap 'rm -f "$TMP"' EXIT
head -c "$MAX_BYTES" > "$TMP"
SIZE=$(stat -c %s "$TMP")
[ "$SIZE" -gt 1000 ] || { echo "no release received ($SIZE bytes)" >&2; exit 2; }
gzip -t "$TMP" 2>/dev/null || { echo "upload is not a valid .tar.gz" >&2; exit 2; }

echo "received release: $((SIZE / 1024)) KB"
sudo -n /usr/local/bin/zenkara360-release "$TMP"
