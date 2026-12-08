# Opens a secure tunnel from this PC's port 5433 to the production database on
# the Zenkara server (65.1.105.78, PostgreSQL on 127.0.0.1:5432 there).
# Keep this window open while the backend runs; close it (Ctrl+C) to disconnect.
#
# server/.env points DATABASE_URL at 127.0.0.1:5433, so the backend only
# reaches the database while this tunnel is open.

$key = Join-Path $env:USERPROFILE '.ssh\zenkara-server.pem'
if (-not (Test-Path $key)) { Write-Error "SSH key not found at $key"; exit 1 }

Write-Host 'Tunnel: localhost:5433 -> Zenkara server database. Ctrl+C to stop.'
ssh -i $key -N `
  -o ExitOnForwardFailure=yes `
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 `
  -L 5433:127.0.0.1:5432 ubuntu@65.1.105.78
