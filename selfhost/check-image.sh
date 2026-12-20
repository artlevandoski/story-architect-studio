#!/bin/sh
# Starts an image on a throwaway data folder and checks the things only a real
# container can show. Usage: sh selfhost/check-image.sh <image>
set -eu
image="$1"; name="studio-check-$$"; data="$(mktemp -d)"; backup="$(mktemp -d)"; url="http://127.0.0.1:18080"; jar="$(mktemp)"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker run --rm -v "$data:/d" -v "$backup:/b" --entrypoint sh "$image" -c "rm -rf /d/* /b/*" || true' EXIT
fail() { echo "FAILED: $1"; docker logs "$name" || true; exit 1; }
ready() { i=0; until curl -fs "$url/healthz" >/dev/null; do i=$((i+1)); [ $i -lt 40 ] || fail "did not start"; sleep 1; done; }
post() { curl -s -o /dev/null -w '%{http_code}' -b "$jar" -c "$jar" -H 'content-type: application/json' -d "$2" "$url$1"; }

docker run -d --name "$name" --security-opt no-new-privileges:true -e PUID=99 -e PGID=100 -e TZ=America/New_York -p 127.0.0.1:18080:8080 -v "$data:/data" -v "$backup:/backup" "$image" >/dev/null
ready
i=0; until [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ]; do i=$((i+1)); [ $i -lt 60 ] || fail "the health check does not pass"; sleep 1; done
[ "$(docker exec "$name" awk '/^Uid/ {print $2}' /proc/1/status)" = 99 ] || fail "the server is not running as PUID"
[ "$(docker exec "$name" stat -c %u:%g /data/studio.sqlite)" = 99:100 ] || fail "the data folder has the wrong owner"
[ "$(docker exec "$name" date +%Z)" != UTC ] || fail "the time zone was not applied"
curl -fs "$url/" | grep -q 'Story Architect Studio' || fail "the web app is not served"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$url/api/session")" = 401 ] || fail "the studio is open without a sign-in"
[ "$(post /api/auth/setup '{"name":"Check","password":"a throwaway password"}')" = 200 ] || fail "setup"
[ "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" "$url/api/session")" = 200 ] || fail "session after setup"

start=$(date +%s); docker stop -t 20 "$name" >/dev/null; [ $(($(date +%s) - start)) -lt 15 ] || fail "did not stop cleanly"
docker start "$name" >/dev/null; ready
[ "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" "$url/api/session")" = 200 ] || fail "the session did not survive a restart"

# The first backup is made at the first start after setup. Restoring it signs every device out.
i=0; until docker exec "$name" sh -c 'ls /backup/*/backups/*Z/backup.json' >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 30 ] || fail "no automatic backup was made"; sleep 1; done
[ "$(docker exec "$name" sh -c 'stat -c %u:%g /backup/*/backups/*Z/studio.sqlite')" = 99:100 ] || fail "the backup has the wrong owner"
docker exec "$name" node server.js restore latest || fail "restore"
docker restart -t 20 "$name" >/dev/null; ready
docker exec "$name" sh -c 'ls -d /data/before-restore-*' >/dev/null || fail "the replaced data was not kept"
[ "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" "$url/api/session")" = 401 ] || fail "a restore did not sign out"
[ "$(post /api/auth/sign-in '{"password":"a throwaway password"}')" = 200 ] || fail "sign-in after a restore"

docker exec "$name" node server.js reset-password >/dev/null || fail "reset-password"
[ "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" "$url/api/session")" = 401 ] || fail "reset-password did not sign out"
echo "The image passed its checks."
