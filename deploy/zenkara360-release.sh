#!/usr/bin/env bash
# Zenkara 360 — apply one release tarball on the production server.
#
#   sudo /usr/local/bin/zenkara360-release /path/to/release.tar.gz
#
# Called by GitHub Actions (.github/workflows/deploy.yml) over SSH as the
# `deploy` user, which may run ONLY this script with sudo. Can also be run by
# hand. The tarball is built on GitHub (or a PC) — nothing is compiled here,
# because this 2 GB server is already short of memory.
#
# Tarball layout:
#   REVISION                 git sha
#   server/dist/             compiled API
#   server/prisma/           schema.prisma + migrations/
#   client/dist/             built frontend (nginx serves it directly)
#   package.json package-lock.json server/package.json client/package.json
#
# Steps: unpack → back up the live dist + DB (only if migrations are pending)
# → swap dist folders → install packages only if one is missing → prisma
# generate → migrate deploy → restart → health check. Any failure after the
# swap puts the previous release back and restarts it.
set -Eeuo pipefail

APP=/opt/zenkara360
SERVICE=zenkara360-api
KEEP=3
LOG=/var/log/zenkara360-deploy.log
LOCK=/run/zenkara360-release.lock

TARBALL=${1:?usage: zenkara360-release <release.tar.gz>}
[ -f "$TARBALL" ] || { echo "no such file: $TARBALL" >&2; exit 2; }

exec 9>"$LOCK"
flock -n 9 || { echo "another release is running" >&2; exit 3; }
exec > >(tee -a "$LOG") 2>&1
log() { echo "[$(date -u +%FT%TZ)] $*"; }

WORK=$(mktemp -d /tmp/zenkara360-release.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$TARBALL" -C "$WORK"
REV=$(cat "$WORK/REVISION" 2>/dev/null || echo unknown)
for p in server/dist/index.js client/dist/index.html server/prisma/schema.prisma; do
  [ -e "$WORK/$p" ] || { log "release $REV is incomplete: missing $p"; exit 4; }
done
log "=== release $REV ==="

STAMP=$(date -u +%Y%m%d-%H%M%S)
PREV="$APP/.releases/$STAMP-before-${REV:0:7}"
mkdir -p "$PREV"
cp -a "$APP/server/dist" "$PREV/server-dist"
cp -a "$APP/client/dist" "$PREV/client-dist"
cp -a "$APP/server/prisma" "$PREV/server-prisma"
cp -a "$APP/package-lock.json" "$PREV/" 2>/dev/null || true

rollback() {
  log "!!! release $REV failed — restoring the previous version"
  rm -rf "$APP/server/dist" "$APP/client/dist" "$APP/server/prisma"
  cp -a "$PREV/server-dist" "$APP/server/dist"
  cp -a "$PREV/client-dist" "$APP/client/dist"
  cp -a "$PREV/server-prisma" "$APP/server/prisma"
  (cd "$APP/server" && npx --no-install prisma generate >/dev/null 2>&1) || true
  systemctl restart "$SERVICE" || true
  log "previous version restored"
}

healthy() {
  for _ in $(seq 1 45); do
    sleep 2
    h=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4000/health || true)
    a=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4000/api/auth/me || true)
    [ "$h" = 200 ] && [ "$a" = 401 ] && return 0
  done
  return 1
}

# 1. Swap in the new files (from here on, a failure rolls back).
trap 'rollback; rm -rf "$WORK"' ERR
rm -rf "$APP/server/dist.new" "$APP/client/dist.new"
cp -a "$WORK/server/dist" "$APP/server/dist.new"
cp -a "$WORK/client/dist" "$APP/client/dist.new"
rm -rf "$APP/server/dist" && mv "$APP/server/dist.new" "$APP/server/dist"
rm -rf "$APP/client/dist" && mv "$APP/client/dist.new" "$APP/client/dist"
rm -rf "$APP/server/prisma" && cp -a "$WORK/server/prisma" "$APP/server/prisma"
for f in package.json package-lock.json server/package.json client/package.json; do
  [ -f "$WORK/$f" ] && cp "$WORK/$f" "$APP/$f"
done
chown -R root:root "$APP/server/dist" "$APP/client/dist" "$APP/server/prisma"
chmod -R u=rwX,go=rX "$APP/server/dist" "$APP/client/dist" "$APP/server/prisma"

# 2. Packages: install only when the new code needs one that isn't here.
cd "$APP/server"
missing=$(grep -rhoE 'require\("[^".][^"]*"\)' dist \
  | sed -E 's/require\("([^"]+)"\)/\1/; s#^(@[^/]+/[^/]+|[^@/][^/]*).*#\1#' | sort -u \
  | while read -r m; do node -e 'require.resolve(process.argv[1])' "$m" 2>/dev/null || echo "$m"; done)
if [ -n "$missing" ]; then
  log "missing packages: $(echo $missing) — running npm ci --omit=dev"
  (cd "$APP" && npm ci --omit=dev --no-audit --no-fund)
fi

# 3. Prisma client for the new schema.
npx --no-install prisma generate >/dev/null
log "prisma client generated"

# 4. Database migrations (only once the database tracks migrations).
if npx --no-install prisma migrate status >"$WORK/migrate.txt" 2>&1; then
  log "database schema is up to date"
elif grep -qiE 'not yet been applied|have not yet been applied' "$WORK/migrate.txt"; then
  DUMP=/var/backups/zenkara360-db-before-${REV:0:7}-$STAMP.dump
  sudo -u postgres pg_dump -Fc zenkara360 > "$WORK/db.dump" && mv "$WORK/db.dump" "$DUMP" && chmod 600 "$DUMP"
  log "pending migrations — database backed up to $DUMP"
  npx --no-install prisma migrate deploy
  log "migrations applied"
else
  log "migrate status could not be read (see below) — not touching the database"
  sed 's/^/    /' "$WORK/migrate.txt" | tail -8
fi

# 5. Restart and check.
systemctl restart "$SERVICE"
nginx -t >/dev/null 2>&1 && systemctl reload nginx
if ! healthy; then
  log "health check failed after restart"
  journalctl -u "$SERVICE" -n 25 --no-pager | sed 's/^/    /'
  false
fi
trap - ERR
echo "$REV" > "$APP/.releases/CURRENT"
log "=== release $REV is live ==="

# 6. Keep only the newest $KEEP rollback points.
ls -1dt "$APP"/.releases/*-before-* 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -rf
