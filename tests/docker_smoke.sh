#!/usr/bin/env bash
set -euo pipefail
tmp="$(mktemp -d)"
name="music-archive-ci-$$"
root="$(pwd)"
project="musicarchiveci$$"
# Use the actual Compose configuration, with a local image and a disposable
# project directory. No registry push, secrets, production host or real data.
compose() {
  docker compose --project-directory "$tmp" --project-name "$project" -f "$root/compose.yaml" -f "$tmp/image.yaml" "$@"
}
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  compose down --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
python tests/preprod_fixture.py prepare "$tmp"
printf 'services:\n  music-archive:\n    image: music-archive:ci\n' > "$tmp/image.yaml"
compose config --quiet
# Always test current base layers and package updates, not a stale package layer.
docker build --pull --no-cache -t music-archive:ci .
docker run --rm --entrypoint apk music-archive:ci info -v libssl3 libcrypto3
# Verify Perl really is absent from both the package inventory and PATH.
docker run --rm --network none --entrypoint sh music-archive:ci -ec '
  for package in perl perl-base; do
    if apk info -e "$package"; then echo "Unexpected Perl package: $package" >&2; exit 1; fi
  done
  if command -v perl; then echo "Unexpected Perl runtime" >&2; exit 1; fi
'
docker run --rm --network none --entrypoint node music-archive:ci -e '
  if (process.versions.node.split(".")[0] !== "22") process.exit(1);
  for (const zone of ["UTC", "Europe/Paris", "Asia/Tokyo"]) new Intl.DateTimeFormat("en", {timeZone: zone}).format(new Date());
  if (new Intl.DateTimeFormat("ja-JP").resolvedOptions().locale !== "ja-JP") process.exit(1);
'
# Native runner and actual final container: identical synthetic fixture, exact
# accounting, comparable import/query timings and independent process RSS.
python - < tests/container_runtime_probe.py > "$tmp/native-runtime.json"
docker run --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m \
  --memory=1536m --entrypoint python music-archive:ci - \
  < tests/container_runtime_probe.py > "$tmp/container-runtime.json"
python tests/container_runtime_probe.py "$tmp/native-runtime.json" "$tmp/container-runtime.json"
# Packaging tools are build-time only; the actual application must still pass all probes.
docker run --rm --network none --entrypoint python music-archive:ci -c 'import importlib.util; assert all(importlib.util.find_spec(n) is None for n in ("pip", "setuptools", "wheel", "ensurepip")); import fastapi, uvicorn, sqlite3'
start() {
  compose run -d --no-deps --name "$name" --publish 127.0.0.1::8000 "$@" music-archive
  port="$(docker port "$name" 8000/tcp | head -1 | cut -d: -f2)"
  base="http://127.0.0.1:$port"
  for i in $(seq 1 45); do
    if curl -fsS "$base/" >/dev/null; then return; fi
    sleep 1
  done
  docker logs "$name"
  return 1
}
start
test "$(docker exec "$name" id -u)" = 10001
docker exec "$name" sh -c 'test ! -w /app && test ! -w /data && test ! -w /data/archive.sqlite3'
test "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$name")" = true
python tests/preprod_fixture.py probe "$tmp" "$base"
docker rm -f "$name" >/dev/null
python tests/preprod_fixture.py verify "$tmp"
# A fresh container has no in-memory state and must recover every result from DB.
start
python tests/preprod_fixture.py probe "$tmp" "$base"
docker rm -f "$name" >/dev/null
python tests/preprod_fixture.py verify "$tmp"
start -e MUSIC_ARCHIVE_DB=/data/missing.sqlite3
python tests/preprod_fixture.py missing "$tmp" "$base"
docker rm -f "$name" >/dev/null
python tests/preprod_fixture.py verify "$tmp"
echo "Read-only non-root Compose preproduction rehearsal passed"
