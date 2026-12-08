# Auto-deploy (GitHub → 360.zenkara.in)

Every push to `main` runs `.github/workflows/deploy.yml`:

1. GitHub builds the server (`tsc`) and the client (`vite`) — never on the
   2 GB server.
2. It packs a release tarball (`REVISION`, `server/dist`, `server/prisma`,
   `client/dist`, package files) and streams it over SSH as user `deploy`.
3. On the server, `zenkara360-deploy-gate` (forced command for that key)
   checks the upload and runs `sudo zenkara360-release <tarball>`, which:
   - keeps a copy of the current release in `/opt/zenkara360/.releases/`
     (newest 3),
   - swaps in the new `server/dist`, `client/dist`, `server/prisma`,
   - runs `npm ci --omit=dev` only when a needed package is missing,
   - runs `prisma generate`; if migrations are pending it first writes a
     `pg_dump` to `/var/backups/`, then `prisma migrate deploy`,
   - restarts `zenkara360-api`, reloads nginx, and waits for
     `/health` = 200 and `/api/auth/me` = 401,
   - **rolls back automatically** if any step or the health check fails.
4. The workflow then checks `https://360.zenkara.in` from outside.

Log on the server: `/var/log/zenkara360-deploy.log`. Live revision:
`/opt/zenkara360/.releases/CURRENT`.

## Server pieces (already installed)

| What | Where |
|---|---|
| Release script | `/usr/local/bin/zenkara360-release` (from `deploy/zenkara360-release.sh`) |
| Upload gate | `/usr/local/bin/zenkara360-deploy-gate` (from `deploy/zenkara360-deploy-gate.sh`) |
| User | `deploy` — no password, key login only |
| Key restriction | `/home/deploy/.ssh/authorized_keys`: `restrict,command="/usr/local/bin/zenkara360-deploy-gate"` |
| sudo | `/etc/sudoers.d/zenkara360-deploy`: only `/usr/local/bin/zenkara360-release` |

After editing either script in `deploy/`, copy it to the server again
(LF line endings, root-owned, mode 755).

## GitHub secrets

Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
|---|---|
| `DEPLOY_SSH_KEY` | the private key file `zenkara-github-deploy` (whole file) |
| `DEPLOY_KNOWN_HOSTS` | output of `ssh-keyscan -t ed25519 65.1.105.78` |
| `VITE_GOOGLE_MAPS_API_KEY` | the Maps key from `client/.env.local` |

Without `DEPLOY_SSH_KEY` the workflow still builds but skips the upload.

## Manual deploy / rollback

- Re-run the last deploy: Actions → Deploy → Run workflow.
- Roll back by hand on the server: copy the folders from the newest
  `/opt/zenkara360/.releases/*-before-*` back to `server/dist`,
  `client/dist`, `server/prisma`, then `sudo systemctl restart zenkara360-api`.
  Database migrations are not undone — restore the matching
  `/var/backups/zenkara360-db-before-*.dump` only if really needed.
