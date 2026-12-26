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
# Every docker command gets </dev/null: this may run from a script that ssh
# feeds on standard input, and `docker compose exec` would swallow the rest.
#
# What a migration prints is not shown: this log is public, and an error of
# the database quotes the row it met. Shown are names of migrations, the
# error's code and the table, column and rule; the whole text stays on the
# server, in $COMPOSE_DIR/migration-failed.log, for root alone.
#
# Test hooks: COMPOSE_DIR, MIGRATIONS_DIR, HEALTH_TRIES, HEALTH_PAUSE.
set -euo pipefail

COMMIT="${1:?usage: release-container.sh <commit>}"
COMPOSE_DIR="${COMPOSE_DIR:-/root/mycongregation}"
MIGRATIONS_DIR="${MIGRATIONS_DIR:-$COMPOSE_DIR/server/src/migrations}"
HEALTH_TRIES="${HEALTH_TRIES:-60}"
HEALTH_PAUSE="${HEALTH_PAUSE:-1}"
cd "$COMPOSE_DIR"

# The new image beside the running server: no ports, not its name, gone after.
aside() { docker compose run --rm --no-deps -T server "$@" </dev/null; }

echo "=== Pending migrations ==="
SHOWN=$(aside npm run --silent migration:show:prod) || {
  echo "The new image cannot read the database. The old server keeps running."
  exit 1
}
# An answer without a single applied one is no answer: «nothing pending»
# would then be a guess.
APPLIED=$(printf '%s\n' "$SHOWN" | grep -c '\[X\]' || true)
[ "$APPLIED" -gt 0 ] || {
  echo "No applied migration listed — cannot tell what is pending. The old server keeps running."
  exit 1
}
PENDING=$(printf '%s\n' "$SHOWN" | sed -n 's/^.*\[ \] *\([A-Za-z0-9_]*\).*$/\1/p')
echo "$APPLIED applied, $(printf '%s' "$PENDING" | grep -c . || true) pending"

STOP=0
for name in $PENDING; do
  file=$(grep -lE "class $name |name = '$name'" "$MIGRATIONS_DIR"/*.ts | head -n 1 || true)
  [ -n "$file" ] || {
    echo "$name is in the image but not in $MIGRATIONS_DIR. The old server keeps running."
    exit 1
  }
  if grep -q '@stops-old-server' "$file"; then
    STOP=1
    echo "  $name — the old server is stopped for it"
  else
    echo "  $name"
  fi
done

if [ -n "$PENDING" ]; then
  if [ "$STOP" = 1 ]; then
    echo "=== Stopping the old server ==="
    docker compose stop server </dev/null
  fi
  echo "=== Running migrations ==="
  FULL="$COMPOSE_DIR/migration-failed.log"
  (umask 077 && : > "$FULL") && chmod 600 "$FULL"
  if aside npm run --silent migration:run:prod > "$FULL" 2>&1; then
    sed -n 's/^.*\(Migration [A-Za-z0-9_]* has been executed successfully\).*$/\1/p' "$FULL"
    rm -f "$FULL"
  else
    echo "A MIGRATION FAILED. All of them were rolled back."
    sed -n 's/^.*\(Migration "[A-Za-z0-9_]*" failed\).*$/  \1/p' "$FULL"
    sed -nE "s/^ *((code|table|column|constraint): '[A-Za-z0-9_]+').*$/  \\1/p" "$FULL" | sort -u
    echo "  the whole text: $FULL on the server"
    if [ "$STOP" = 1 ]; then
      # start, not up: the old container, with the old image.
      docker compose start server </dev/null
    fi
    echo "The old server keeps running on the old schema."
    exit 1
  fi
fi

echo "=== Replacing the server ==="
docker compose up -d server </dev/null

echo "=== Waiting until it answers as ${COMMIT:0:7} ==="
for i in $(seq 1 "$HEALTH_TRIES"); do
  if docker compose exec -T server wget -qO- http://127.0.0.1:3000/api/health </dev/null 2>/dev/null \
    | grep -q "\"commit\":\"$COMMIT\""; then
    echo "Answers after ${i} tries."
    exit 0
  fi
  sleep "$HEALTH_PAUSE"
done
echo "THE NEW SERVER DOES NOT ANSWER as ${COMMIT:0:7}. Its last lines:"
docker compose logs --tail=40 server </dev/null || true
exit 1
