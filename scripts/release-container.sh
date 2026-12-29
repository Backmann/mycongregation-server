#!/usr/bin/env bash
# The new server takes the old one's place (26 December 2026).
#
#   release-container.sh <commit>
#
# Called by the deploy when the new source is in place. Under one lock: the
# old server is remembered, the image built, the database copied, migrated,
# the server replaced.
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
# and the deploy is red all the same. Not after a migration marked
# @stops-old-server went through: the old code cannot live with the schema
# there is now, and would do harm, not good. With other migrations it can:
# that is what the mark is for, and the release rehearsal tries it.
#
# The old image gets a name of its own BEFORE the build. The build takes its
# name away, and one of docker's two image stores deletes an image without a
# name at once, though its container runs: there would be nothing to come back
# to (found by the review of 26 December). It keeps the name
# (mycongregation-server:before-release) until the next release. After a
# @stops-old-server migration do not start it by hand: it cannot live with
# the schema.
#
# That there is no way back outlives this script: .no-way-back is written
# before a marked migration, with the migration's name and the commits that
# know the new schema. It goes when one of those commits answers, however it
# came up, or when the migration turns out to be still pending. While it is
# there, no release brings an old server back.
#
# What was printed last is in release-last.log as well.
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
# Never while a meeting is held, nor half an hour before one.
#
# Test hooks: COMPOSE_DIR, MIGRATIONS_DIR, BACKUP, HEALTH_SECONDS, HEALTH_PAUSE.
set -euo pipefail

COMMIT="${1:-}"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || {
  echo "usage: release-container.sh <the full commit>. Nothing was changed."
  exit 1
}
COMPOSE_DIR="${COMPOSE_DIR:-/root/mycongregation}"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-$COMPOSE_DIR/server/src/migrations}"
BACKUP="${BACKUP:-$COMPOSE_DIR/server/scripts/pre-deploy-backup.sh}"
# In all, however long each question takes: a server that hangs, too.
HEALTH_SECONDS="${HEALTH_SECONDS:-60}"
HEALTH_PAUSE="${HEALTH_PAUSE:-1}"
# The name of the container, not «the first of the service»: a container left
# over from a `compose run` belongs to the service as well.
SERVER="mycongregation-server"

if [ -z "${RELEASE_DETACHED:-}" ]; then
  RELAY=$(mktemp)
  RELEASE_DETACHED=$$ RELEASE_RELAY="$RELAY" setsid --wait bash "$0" "$@" > "$RELAY" 2>&1 </dev/null &
  WORK=$!
  tail -n +1 -s 0.3 -f --pid="$WORK" "$RELAY" &
  # The tail gone before the work: nobody reads any more (a cut ssh closes
  # the pipe and sends no signal). This leaves too, and the work sees it.
  RC=0
  wait -n "$WORK" "$!" || RC=$?
  if kill -0 "$WORK" 2>/dev/null; then exit 1; fi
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
BUILT=0    # the image's name belongs to the new one
REPLACED=0 # the new server took the place
# 1 while the old server can live with the schema there is.
NO_WAY_BACK="$COMPOSE_DIR/.no-way-back"
SAFE_BACK=1
[ ! -e "$NO_WAY_BACK" ] || SAFE_BACK=0
reopen() {
  SAFE_BACK=1
  rm -f "$NO_WAY_BACK"
}
# Open again if every migration that closed it is among those still pending.
reopen_if_pending() {
  local name
  [ -e "$NO_WAY_BACK" ] || return 0
  while read -r name; do
    grep -qx "$name" <<< "$1" || return 0
  done < <(sed -n 's/^migration //p' "$NO_WAY_BACK")
  reopen
}

# The commit the running server names; nothing if it does not answer.
answers() {
  timeout 10 docker compose exec -T server timeout 5 wget -qO- -T 3 http://127.0.0.1:3000/api/health </dev/null 2>/dev/null \
    | sed -n 's/.*"commit":"\([0-9a-f]\{40\}\)".*/\1/p' || true
}
about() { docker inspect -f "$1" "$SERVER" </dev/null 2>/dev/null || true; }

# Waits until the server answers as the commit given («any» — as whatever).
# Gives up early when it keeps falling over or was never started: nobody is
# helped by a minute more.
wait_for() {
  local said fell since=$SECONDS
  while :; do
    said=$(answers)
    if [ "$said" = "$1" ] || { [ "$1" = any ] && [ -n "$said" ]; }; then
      echo "Answers after $((SECONDS - since))s."
      return 0
    fi
    # After the question: the last one is asked when the time is up.
    [ $((SECONDS - since)) -lt "$HEALTH_SECONDS" ] || return 1
    fell=$(about '{{.RestartCount}}')
    # Where there is no way back, it is given its whole minute.
    if [ "$SAFE_BACK" = 1 ] && [[ "$fell" =~ ^[0-9]+$ ]] && [ "$fell" -ge 3 ]; then
      echo "It has fallen over $fell times."
      return 1
    fi
    case "$(about '{{.State.Status}}')" in
      "" | created) [ $((SECONDS - since)) -lt 10 ] || { echo "It was never started."; return 1; } ;;
    esac
    sleep "$HEALTH_PAUSE"
  done
}

# Not while a meeting is held (src/release-window): the running server knows
# the hours. One that cannot say — it is down, or older than the question —
# holds nothing up: this release may be the repair.
echo "=== Is a meeting held now? ==="
if [ "${DURING_A_MEETING:-}" = yes ]; then
  echo "Not asked: DURING_A_MEETING=yes."
else
  WINDOW=$(timeout 40 docker compose exec -T server timeout 30 node dist/src/release-window/cli.js </dev/null 2>/dev/null | tail -c 20 || true)
  case "$WINDOW" in
    *meeting)
      echo "Yes, or within half an hour. The running server and the database were not touched. Run this deploy again after the meeting."
      echo "For a repair that cannot wait: DURING_A_MEETING=yes."
      exit 1
      ;;
    *quiet) echo "No." ;;
    *) echo "The running server cannot tell. Going on." ;;
  esac
fi

echo "=== The server there is now ==="
IMAGE_NAME=$(about '{{.Config.Image}}')
OLD_COMMIT=""
for i in 1 2 3 4 5; do
  OLD_COMMIT=$(answers)
  [ -z "$OLD_COMMIT" ] || break
  sleep "$HEALTH_PAUSE"
done
# One that is silent is kept aside, but does not push out the last good one.
KEPT="$SERVER:before-release"
[ -n "$OLD_COMMIT" ] || KEPT="$SERVER:before-release-silent"
if [ -z "$IMAGE_NAME" ]; then
  KEPT=""
  echo "None. If the new one does not answer, there is nothing to come back to."
elif [[ "$IMAGE_NAME" == sha256:* ]] || ! docker tag "$(about '{{.Image}}')" "$KEPT" </dev/null; then
  if [ -n "$OLD_COMMIT" ]; then
    echo "The image of the running server cannot be kept, there would be no way back. Nothing was changed."
    echo "Most likely an image was built by hand and never started: «docker compose up -d server» on the server starts it."
    exit 1
  fi
  # The site is down as it is: this release may be the one that repairs it.
  KEPT=""
  echo "WARNING: its image cannot be kept. If the new one does not answer, there is nothing to come back to."
else
  echo "${OLD_COMMIT:-It does not answer}, kept as $KEPT"
fi
if [ "$SAFE_BACK" = 0 ]; then
  if [ -n "$OLD_COMMIT" ] && grep -qx "commit $OLD_COMMIT" "$NO_WAY_BACK"; then
    reopen # it knows the new schema, and it answers
  else
    echo "WARNING: an earlier release took away what the old server needs. No way back ($NO_WAY_BACK)."
  fi
fi

at_the_end() {
  RC=$?
  set +e
  if [ "$REPLACED" = 0 ]; then
    # The old server goes on; its image takes its name back, so that whatever
    # starts the server later (a restart, a hand) does not start the new code
    # on the old schema.
    if [ "$BUILT" = 1 ] && [ "$MIGRATED" = 0 ]; then
      { [ -n "$KEPT" ] && [ "$SAFE_BACK" = 1 ] && docker tag "$KEPT" "$IMAGE_NAME" </dev/null; } ||
        echo "WARNING: the image's name belongs to the NEW code. Do not run «docker compose up» by hand."
    fi
    if [ "$STOPPED" = 1 ]; then
      if [ "$MIGRATED" = 1 ]; then
        docker compose up -d --no-deps server </dev/null
      elif [ "$SAFE_BACK" = 0 ]; then
        echo "THE SITE IS DOWN. The old server is not started: it is not certain that it can live with the database."
      else
        # start, not up: the old container, with the old image.
        docker compose start server </dev/null
        wait_for "${OLD_COMMIT:-any}" || echo "THE SITE IS DOWN. The old server does not answer."
      fi
    fi
  fi
  # For whoever lost the connection; the relay removes its file itself, if
  # it is still there.
  sleep 0.2
  cp "$RELEASE_RELAY" "$COMPOSE_DIR/release-last.log" 2>/dev/null
  [ -d "/proc/$RELEASE_DETACHED" ] || rm -f "$RELEASE_RELAY"
  exit "$RC"
}
trap at_the_end EXIT

# Up to here and through the build nothing is lost by stopping, and nobody
# would see the end of it.
still_watched() {
  echo "done"
  sleep 1 # a relay whose reader is gone falls over that line
  [ -d "/proc/$RELEASE_DETACHED" ] || {
    echo "The connection was cut. Nothing was changed."
    exit 1
  }
}

echo "=== Building the image ==="
BUILT=1
docker compose build server </dev/null
still_watched

echo "=== Database copy before the release ==="
bash "$BACKUP" "$COMMIT" </dev/null
still_watched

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
reopen_if_pending "$PENDING"

MARKED=""
for name in $PENDING; do
  file=$(grep -lE "class $name( |$)" "$MIGRATIONS_DIR"/*.ts | head -n 1 || true)
  [ -n "$file" ] || {
    echo "$name is in the image but not in $MIGRATIONS_DIR. Nothing was changed."
    exit 1
  }
  if grep -qE '^[[:space:]]*(/\*\*|\*|//)[[:space:]]*@stops-old-server:' "$file"; then
    STOP=1
    MARKED="$MARKED $name"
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
  if [ "$STOP" = 1 ]; then
    { echo "commit $COMMIT"; printf 'migration %s\n' $MARKED; } >> "$NO_WAY_BACK"
    SAFE_BACK=0
  fi
  if aside npm run --silent migration:run:prod > "$FULL" 2>&1; then
    MIGRATED=1
  else
    # Failed — or only the docker client was lost while the work went on. The
    # container is waited for, and the database asked what it has.
    AT_WORK=yes
    for i in $(seq 1 60); do
      AT_WORK=$(docker ps -q --filter label=com.docker.compose.oneoff=True --filter label=com.docker.compose.service=server </dev/null) || AT_WORK=unknown
      [ -n "$AT_WORK" ] || break
      sleep "$HEALTH_PAUSE"
    done
    if [ -n "$AT_WORK" ]; then
      LEFT="unknown"
    elif LEFT=$(pending); then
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
        reopen_if_pending "$LEFT"
      else
        echo "THE STATE OF THE DATABASE IS NOT CERTAIN. Look at it before anything else."
      fi
      exit 1
    fi
  fi
  rm -f "$FULL"
  echo "applied: $(echo $PENDING)"
fi

# From here on nothing ends the script before its end: a disk that is full
# must not stand between a dead server and the old one.
set +e
echo "=== Replacing the server ==="
REPLACED=1
# This one, too, knows the schema that closed the way back.
[ "$SAFE_BACK" = 1 ] || echo "commit $COMMIT" >> "$NO_WAY_BACK"
# --no-deps: with a database that is «unhealthy» for a moment compose removes
# the old container and then does not start the new one.
docker compose up -d --no-deps server </dev/null

echo "=== Waiting until it answers as ${COMMIT:0:7} ==="
if wait_for "$COMMIT"; then
  reopen
  exit 0
fi

docker compose logs --tail=300 server > "$COMPOSE_DIR/release-server.log" 2>&1 </dev/null
echo "THE NEW SERVER DOES NOT ANSWER as ${COMMIT:0:7}."
about '{{.State.Status}}, restarts {{.RestartCount}}, out of memory {{.State.OOMKilled}}'
echo "Kinds of errors in its last lines (the whole text: release-server.log on the server):"
kinds "$COMPOSE_DIR/release-server.log"

if [ -z "$KEPT" ]; then
  echo "THE SITE IS DOWN. There is no old server to come back to."
  exit 1
fi
if [ "$SAFE_BACK" = 0 ]; then
  echo "THE SITE IS DOWN. The old server is not brought back: it cannot live with a migration that went through."
  exit 1
fi

echo "=== Bringing the old server back (${OLD_COMMIT:-it did not answer before either}) ==="
docker tag "$KEPT" "$IMAGE_NAME" </dev/null || {
  echo "THE SITE IS DOWN. The old image could not take its name back."
  exit 1
}
docker compose up -d --no-build --no-deps --force-recreate server </dev/null
if wait_for "${OLD_COMMIT:-any}"; then
  echo "THE OLD SERVER IS BACK. The release has failed."
  [ "$MIGRATED" = 0 ] || echo "The migrations stay: the old server lives with them, and the next release goes on from there."
else
  docker compose logs --tail=300 server > "$COMPOSE_DIR/release-old-server.log" 2>&1 </dev/null
  echo "THE SITE IS DOWN. The old server does not answer either (release-old-server.log on the server)."
fi
exit 1
