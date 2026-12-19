#!/bin/sh
# Starts an image on a throwaway data folder and checks the things only a real
# container can show. Usage: sh selfhost/check-image.sh <image>
set -eu
image="$1"; name="studio-check-$$"; data="$(mktemp -d)"; url="http://127.0.0.1:18080"; jar="$(mktemp)"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker run --rm -v "$data:/d" --entrypoint sh "$image" -c "rm -rf /d/*" || true' EXIT
fail() { echo "FAILED: $1"; docker logs "$name" || true; exit 1; }
ready() { i=0; until curl -fs "$url/healthz" >/dev/null; do i=$((i+1)); [ $i -lt 40 ] || fail "did not start"; sleep 1; done; }
post() { curl -s -o /dev/null -w '%{http_code}' -b "$jar" -c "$jar" -H 'content-type: application/json' -d "$2" "$url$1"; }

docker run -d --name "$name" --security-opt no-new-privileges:true -e PUID=99 -e PGID=100 -e TZ=America/New_York -p 127.0.0.1:18080:8080 -v "$data:/data" "$image" >/dev/null
ready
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
docker exec "$name" node server.js reset-password >/dev/null || fail "reset-password"
[ "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" "$url/api/session")" = 401 ] || fail "reset-password did not sign out"
echo "The image passed its checks."
