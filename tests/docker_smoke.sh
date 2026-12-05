#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp -d)"
name="music-archive-ci-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
printf 'Track Name\nDocker test\n' > "$tmp/demo.csv"
python -m app.admin --db "$tmp/archive.sqlite3" "$tmp/demo.csv"
chmod 755 "$tmp"
chmod 644 "$tmp/archive.sqlite3"
# Always test current base layers and package updates, not a stale cached apt layer.
docker build --pull --no-cache -t music-archive:ci .
docker run --rm --entrypoint dpkg-query music-archive:ci -W openssl libssl3t64 openssl-provider-legacy
docker run -d --name "$name" --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 -p 127.0.0.1::8000 -v "$tmp:/data:ro" music-archive:ci
port="$(docker port "$name" 8000/tcp | head -1 | cut -d: -f2)"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$port/api/stats" >/dev/null; then break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:$port/api/analysis?kind=library" >/dev/null
curl -fsS -D "$tmp/headers" -o /dev/null "http://127.0.0.1:$port/"
if grep -qi '^server:' "$tmp/headers"; then
  echo "Unexpected server identification header"; exit 1
fi
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/api/wrapped")" = 405
test "$(docker exec "$name" id -u)" = 10001
docker exec "$name" sh -c 'test ! -w /app && test ! -w /data'
echo "Read-only non-root container smoke passed"
