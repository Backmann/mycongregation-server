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
# IF THE NEW SERVER DOES NOT ANSWER, THE OLD ONE COMES BACK, by its own image,
# and the deploy is red all the same. Not when
#   - it did not answer before the release either: nothing to come back to;
#   - a migration marked @stops-old-server went through: the old code cannot
#     live with the schema there is now, and would do harm, not good.
# With other migrations it can: that is what the mark is for, and the release
# rehearsal tries it.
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
# Test hooks: COMPOSE_DIR, MIGRATIONS_DIR, HEALTH_SECONDS, HEALTH_PAUSE.
set -euo pipefail

COMMIT="${1:-}"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || {
  echo "usage: release-container.sh <the full commit>. Nothing was changed."
  exit 1
}
COMPOSE_DIR="${COMPOSE_DIR:-/root/mycongregation}"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-$COMPOSE_DIR/server/src/migrations}"
# In all, however long each question takes: a server that hangs, too.
HEALTH_SECONDS="${HEALTH_SECONDS:-60}"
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
STOP=0     # a pending migration is marked: the old server cannot live with it

# The commit the running server names; nothing if it does not answer.
answers() {
  docker compose exec -T server wget -qO- -T 3 http://127.0.0.1:3000/api/health </dev/null 2>/dev/null \
    | sed -n 's/.*"commit":"\([0-9a-f]\{40\}\)".*/\1/p' || true
}
container() { docker compose ps -a -q server </dev/null 2>/dev/null | head -n 1 || true; }
about() { docker inspect -f "$1" "$2" </dev/null 2>/dev/null || true; }

# The old server, while it is still there. The build has already given its
# image's name to the new one, so it gets a name of its own: an image without
# one is what a cleaning of the disk takes first.
OLD_CONTAINER=$(container)
OLD_IMAGE="" IMAGE_NAME=""
if [ -n "$OLD_CONTAINER" ]; then
  OLD_IMAGE=$(about '{{.Image}}' "$OLD_CONTAINER")
  IMAGE_NAME=$(about '{{.Config.Image}}' "$OLD_CONTAINER")
fi
OLD_COMMIT=$(answers)
PREVIOUS="mycongregation-server:before-release"
[ -z "$OLD_IMAGE" ] || docker tag "$OLD_IMAGE" "$PREVIOUS" </dev/null || OLD_IMAGE=""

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

# Waits until the server answers as the commit given. Gives up early when it
# keeps falling over: nobody is helped by a minute more.
wait_for() {
  local fell since=$SECONDS
  while [ $((SECONDS - since)) -lt "$HEALTH_SECONDS" ]; do
    if [ "$(answers)" = "$1" ]; then
      echo "Answers after $((SECONDS - since))s."
      return 0
    fi
    fell=$(about '{{.RestartCount}}' "$(container)")
    if [ "${fell:-0}" -ge 3 ] 2>/dev/null; then
      echo "It has fallen over ${fell} times."
      return 1
    fi
    sleep "$HEALTH_PAUSE"
  done
  return 1
}

echo "=== Replacing the server ==="
UP=1
docker compose up -d server </dev/null || UP=0
STOPPED=0

echo "=== Waiting until it answers as ${COMMIT:0:7} ==="
if [ "$UP" = 1 ] && wait_for "$COMMIT"; then
  docker rmi "$PREVIOUS" </dev/null >/dev/null 2>&1 || true
  exit 0
fi

docker compose logs --tail=300 server > "$COMPOSE_DIR/release-server.log" 2>&1 </dev/null || true
echo "THE NEW SERVER DOES NOT ANSWER as ${COMMIT:0:7}."
docker compose ps -a server --format '{{.State}} {{.Status}}' </dev/null || true
echo "Kinds of errors in its last lines (the whole text: release-server.log on the server):"
kinds "$COMPOSE_DIR/release-server.log"

if [ -z "$OLD_IMAGE" ] || [ -z "$IMAGE_NAME" ] || [ -z "$OLD_COMMIT" ]; then
  echo "THE SITE IS DOWN. There is no old server to come back to: it did not answer before this release either."
  exit 1
fi
if [ "$MIGRATED" = 1 ] && [ "$STOP" = 1 ]; then
  echo "THE SITE IS DOWN. The old server is not brought back: it cannot live with the migration that went through."
  exit 1
fi

echo "=== Bringing the old server back (${OLD_COMMIT:0:7}) ==="
# Its image takes the name back, so that whatever starts the server later —
# a restart of the machine, a hand — starts this one.
docker tag "$OLD_IMAGE" "$IMAGE_NAME" </dev/null || {
  echo "THE SITE IS DOWN. The old image is gone."
  exit 1
}
docker compose up -d --no-build --force-recreate server </dev/null || true
if wait_for "$OLD_COMMIT"; then
  echo "THE OLD SERVER IS BACK: the site runs as before the release, which has failed."
else
  echo "THE SITE IS DOWN. The old server does not answer either."
fi
exit 1
