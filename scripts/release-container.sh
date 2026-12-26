#!/usr/bin/env bash
# The new server takes the old one's place (26 December 2026).
#
#   release-container.sh <commit>
#
# Called by the deploy when the new image is built and the database copied.
# THE DATABASE FIRST, THEN THE SERVER. Until this script the order was the
# other way round: for ten seconds of every deploy with a migration the new
# code ran on the old schema (measured on 25 December: 106 of 660 requests
# answered 500), and a migration that failed left it so for good.
#
#   - Nothing pending: the container is replaced, nothing else.
#   - Pending: the migrations run in a container of their own, made from the
#     new image, while the OLD server keeps serving. If one fails, all are
#     rolled back (one transaction) and this stops: the old server and the
#     old schema are untouched.
#   - Pending and marked @stops-old-server (it takes away or changes what the
#     old code uses): the old server is stopped first. If the migration
#     fails, the old server is started again.
#
# Which migrations need the mark is held by
# src/common/migrations-old-server.spec.ts.
#
# IT FINISHES WHAT IT BEGAN. The work runs detached, writing to a file that
# is only relayed here: a connection cut in the middle (the deploy runs over
# ssh) ends the relay, not the work — or a server stopped for a migration
# would stay stopped.
#
# WHAT IS SHOWN IS PUBLIC (the log of the deploy). An error of the database
# quotes the row it met, and the server's own log names who signs in. So only
# names of migrations, codes, tables, columns, rules and error classes are
# printed; whole texts stay on the server in $COMPOSE_DIR/release-*.log, for
# root alone.
#
# Test hooks: COMPOSE_DIR, MIGRATIONS_DIR, HEALTH_TRIES, HEALTH_PAUSE.
set -euo pipefail

COMMIT="${1:-}"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || {
  echo "usage: release-container.sh <the full commit>. Nothing was changed."
  exit 1
}
COMPOSE_DIR="${COMPOSE_DIR:-/root/mycongregation}"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-$COMPOSE_DIR/server/src/migrations}"
HEALTH_TRIES="${HEALTH_TRIES:-60}"
HEALTH_PAUSE="${HEALTH_PAUSE:-1}"

if [ -z "${RELEASE_DETACHED:-}" ]; then
  RELAY=$(mktemp)
  RELEASE_DETACHED=1 setsid --wait bash "$0" "$@" > "$RELAY" 2>&1 </dev/null &
  WORK=$!
  tail -n +1 -s 0.3 -f --pid="$WORK" "$RELAY" &
  RC=0
  wait "$WORK" || RC=$?
  wait || true
  rm -f "$RELAY"
  exit "$RC"
fi

cd "$COMPOSE_DIR"
umask 077
# One at a time, also when an earlier one lost its connection.
exec 9> "$COMPOSE_DIR/.release.lock"
flock -n 9 || {
  echo "Another release is still at work. Nothing was changed."
  exit 1
}

STOPPED=0  # the old server was stopped by this script and nothing runs yet
MIGRATED=0 # the schema is the new one
bring_back() {
  RC=$?
  if [ "$STOPPED" = 1 ]; then
    if [ "$MIGRATED" = 1 ]; then
      docker compose up -d server </dev/null || true
    else
      # start, not up: the old container, with the old image.
      docker compose start server </dev/null || true
    fi
  fi
  exit "$RC"
}
trap bring_back EXIT

# The new image beside the running server: no ports, not its name, gone
# after. A lock that is not given within five seconds fails the migration:
# while it waits, every request to that table waits behind it.
aside() {
  docker compose run --rm --no-deps -T -e PGOPTIONS='-c lock_timeout=5s' server "$@" </dev/null
}
# The names still pending; fails unless at least one applied is listed too:
# «nothing pending» from an empty answer would be a guess.
pending() {
  local shown
  shown=$(aside npm run --silent migration:show:prod 2> release-show.log) || return 1
  grep -q '\[X\]' <<< "$shown" || return 1
  sed -n 's/^.*\[ \] *\([A-Za-z0-9_]*\).*$/\1/p' <<< "$shown"
}
# Error classes only, with how many of each.
kinds() { grep -oE '\b[A-Z][A-Za-z]*(Error|Exception)\b' "$1" | sort | uniq -c || true; }

echo "=== Pending migrations ==="
PENDING=$(pending) || {
  echo "The new image cannot tell what is pending. Nothing was changed."
  exit 1
}

STOP=0
for name in $PENDING; do
  file=$(grep -lE "class $name( |$)" "$MIGRATIONS_DIR"/*.ts | head -n 1 || true)
  [ -n "$file" ] || {
    echo "$name is in the image but not in $MIGRATIONS_DIR. Nothing was changed."
    exit 1
  }
  if grep -qE '^[[:space:]]*(/\*\*|\*|//)[[:space:]]*@stops-old-server:' "$file"; then
    STOP=1
    echo "  $name — the old server is stopped for it"
  else
    echo "  $name"
  fi
done
[ -n "$PENDING" ] || echo "  none"

if [ -n "$PENDING" ]; then
  if [ "$STOP" = 1 ]; then
    echo "=== Stopping the old server ==="
    STOPPED=1
    docker compose stop server </dev/null
  fi
  echo "=== Running migrations ==="
  FULL="$COMPOSE_DIR/release-migration.log"
  if aside npm run --silent migration:run:prod > "$FULL" 2>&1; then
    MIGRATED=1
  else
    # Failed — or only the docker client was lost while the work went on. The
    # container is waited for, and the database asked what it has.
    for i in $(seq 1 60); do
      [ -n "$(docker ps -q --filter label=com.docker.compose.oneoff=True --filter label=com.docker.compose.service=server </dev/null)" ] || break
      sleep "$HEALTH_PAUSE"
    done
    if LEFT=$(pending); then
      [ -n "$LEFT" ] || MIGRATED=1
    else
      LEFT="unknown"
    fi
    if [ "$MIGRATED" = 0 ]; then
      echo "A MIGRATION FAILED."
      sed -n 's/^.*\(Migration "[A-Za-z0-9_]*" failed\).*$/  \1/p' "$FULL"
      sed -nE "s/^ *((code|table|column|constraint): '[A-Za-z0-9_]+').*$/  \1/p" "$FULL" | sort -u
      grep -q 'lock timeout' "$FULL" && echo "  a table was busy for five seconds: try again"
      echo "  the whole text: $FULL on the server"
      if [ "$LEFT" = "$PENDING" ]; then
        echo "All of them were rolled back: the old server, the old schema."
      else
        echo "THE STATE OF THE DATABASE IS NOT CERTAIN. Look at it before anything else."
      fi
      exit 1
    fi
  fi
  rm -f "$FULL"
  echo "applied: $(echo $PENDING)"
fi

echo "=== Replacing the server ==="
docker compose up -d server </dev/null
STOPPED=0

echo "=== Waiting until it answers as ${COMMIT:0:7} ==="
for i in $(seq 1 "$HEALTH_TRIES"); do
  if docker compose exec -T server wget -qO- http://127.0.0.1:3000/api/health </dev/null 2>/dev/null \
    | grep -q "\"commit\":\"$COMMIT\""; then
    echo "Answers after ${i} tries."
    exit 0
  fi
  sleep "$HEALTH_PAUSE"
done
docker compose logs --tail=300 server > "$COMPOSE_DIR/release-server.log" 2>&1 </dev/null || true
echo "THE NEW SERVER DOES NOT ANSWER as ${COMMIT:0:7}."
docker compose ps server --format '{{.State}} {{.Status}}' </dev/null || true
echo "Kinds of errors in its last lines (the whole text: release-server.log on the server):"
kinds "$COMPOSE_DIR/release-server.log"
exit 1
