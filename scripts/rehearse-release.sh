#!/usr/bin/env bash
# A dress rehearsal of a release on the production server, before anyone uses
# it (3 November 2026, written for the move to Node 24).
#
#   bash rehearse-release.sh <branch>
#   REHEARSAL_ENV="WHERE_INVALID_VALUES=throw" bash rehearse-release.sh main
#
# REHEARSAL_INVENTORY=1 lists, row by row, what the retention rules would
# remove, removes it on the copy and compares every table before and after.
#
# REHEARSAL_ENV: extra KEY=value settings for the rehearsal only (space
# separated), on top of production's own — to try a setting before it is set
# live. REHEARSAL_SWEEP=0 skips the sweep (scripts/rehearsal-sweep.cjs: every
# GET route under every role, every scheduled job once).
#
# Builds the branch's image here, on the server, and runs it against a fresh
# copy of the live database — next to production, never in its place:
#
#   - The copy lives in a throwaway Postgres whose data is in RAM (tmpfs), on
#     a Docker network created with --internal: nothing on it can reach the
#     internet or the live containers. The rehearsal app runs its schedulers
#     against the copy, and any reminder, e-mail or push it tries to send has
#     nowhere to go. SMTP is also pointed at an address that does not exist.
#   - The copy never touches the disk and never leaves the server: pg_dump of
#     the live database is piped straight into the throwaway one.
#   - The live database is only read: one pg_dump (as the nightly backup does)
#     and one `SELECT 1` over TLS with the app's own credentials, to prove the
#     new image's OpenSSL still talks to it.
#   - Nothing printed here carries personal data: counts, names of checks,
#     versions, error class names. No rows, no e-mails, no hashes.
#   - Everything it creates is removed at the end, pass or fail.
#
# Exits non-zero if any check fails. A rehearsal that fails has changed
# nothing: production keeps running as it was.
set -euo pipefail

REF="${1:?usage: rehearse-release.sh <branch>}"
REPO="Backmann/mycongregation-server"
LIVE_APP="mycongregation-server"
LIVE_DB="mycongregation-postgres"
NET="mcg-rehearsal-net"
DB="mcg-rehearsal-db"
APP="mcg-rehearsal-app"
OLD="mcg-rehearsal-old"
IMG="mycongregation-server:rehearsal"
SWEEP="mcg-rehearsal-sweep"

EXTRA_ENV=()
for kv in ${REHEARSAL_ENV:-}; do
  [[ "$kv" =~ ^[A-Z][A-Z0-9_]*=[A-Za-z0-9_.:-]*$ ]] || { echo "REHEARSAL_ENV: not KEY=value: $kv"; exit 1; }
  # What keeps the rehearsal away from production is not for this to change.
  [[ "$kv" =~ ^(POSTGRES_|SMTP_|JWT_|KEK_|SWEEP_|REDIS_) ]] && { echo "REHEARSAL_ENV: $kv is not allowed here"; exit 1; }
  EXTRA_ENV+=(-e "$kv")
done

# Tokens signed during the rehearsal (the sweep signs one per role) must not
# be valid on production: the rehearsal gets secrets of its own, never shown.
rand() { head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | head -c 48; }
OWN_SECRETS=(-e "JWT_SECRET=$(rand)" -e "JWT_REFRESH_SECRET=$(rand)")

SRC=$(mktemp -d)
ENVF=$(mktemp -p /dev/shm 2>/dev/null || mktemp)
MIGLOG=$(mktemp -p /dev/shm 2>/dev/null || mktemp)
chmod 600 "$ENVF"
FAILED=0

cleanup() {
  docker rm -f "$SWEEP" "$APP" "$OLD" "$DB" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker image rm "$IMG" >/dev/null 2>&1 || true
  rm -rf "$SRC" "$ENVF" "$MIGLOG"
}
trap cleanup EXIT

ok()   { echo "  ok    $*"; }
bad()  { echo "  FAIL  $*"; FAILED=1; }
step() { echo ""; echo "== $*"; }

# Leftovers of an interrupted earlier run would make this one lie.
docker rm -f "$SWEEP" "$APP" "$OLD" "$DB" >/dev/null 2>&1 || true
docker network rm "$NET" >/dev/null 2>&1 || true

step "Source of $REF"
SHA=$(curl -fsS "https://api.github.com/repos/$REPO/commits/$REF" | sed -n 's/^  "sha": "\([0-9a-f]\{40\}\)".*/\1/p' | head -n 1)
[ -n "$SHA" ] || { echo "Cannot resolve $REF on GitHub."; exit 1; }
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$SHA" | tar -xz -C "$SRC" --strip-components=1
ok "commit ${SHA:0:7}"

step "Build the image (as the deploy does, on this server)"
if docker build -t "$IMG" "$SRC" > "$SRC/build.log" 2>&1; then
  ok "image built"
else
  tail -n 30 "$SRC/build.log"; echo "BUILD FAILED"; exit 1
fi

step "The image itself"
docker run --rm --entrypoint sh "$IMG" -c '
  echo "  node  $(node -v)"
  [ -f dist/src/main.js ] || { echo "  no dist/src/main.js, which the image starts"; exit 1; }
  echo "  ok    entry point dist/src/main.js"
  echo "  user  $(id -un)"
  node -e "const b=require(\"bcrypt\");const h=b.hashSync(\"check\",4);if(!b.compareSync(\"check\",h)||b.compareSync(\"wrong\",h))process.exit(1)" && echo "  ok    bcrypt loads, hashes and verifies"
' || bad "the image cannot run its own basics"

# The live container's environment, for the same configuration and secrets.
# Kept in RAM where possible, mode 600, removed at the end, never printed.
# The base image's own variables (PATH, NODE_VERSION…) are left out: they
# describe the OLD image and must not override the new one's.
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$LIVE_APP" \
  | grep -v '^$' | grep -vE '^(PATH|NODE_VERSION|YARN_VERSION|HOME|HOSTNAME)=' > "$ENVF"
for v in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD; do
  grep -q "^$v=." "$ENVF" || { echo "The live container has no $v — cannot rehearse."; exit 1; }
done

# The network the live app reaches its database on, found rather than
# assumed: its compose name is not the Docker network's name.
nets_of() { docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$1" | grep -v '^$' | sort; }
LIVE_NET=$(comm -12 <(nets_of "$LIVE_APP") <(nets_of "$LIVE_DB") | head -n 1)
[ -n "$LIVE_NET" ] || { echo "The live app and database share no network — cannot rehearse."; exit 1; }

step "TLS from the new image to the LIVE database (read-only: SELECT 1)"
docker run --rm --network "$LIVE_NET" --env-file "$ENVF" --entrypoint node "$IMG" -e '
  const { Client } = require("pg");
  const c = new Client({ host: process.env.POSTGRES_HOST, port: +process.env.POSTGRES_PORT,
    user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DB,
    ssl: process.env.POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : false });
  c.connect().then(() => c.query("SELECT 1"))
   .then(() => { const s = c.connection.stream; console.log("  ok    connected" + (s.getProtocol ? ", " + s.getProtocol() + " " + s.getCipher().name : " (no TLS)")); return c.end(); })
   .catch(e => { console.log("  FAIL  " + e.message); process.exit(1); });
' || bad "the new image cannot reach the live database"

step "Throwaway copy of the live database (RAM only, isolated network)"
docker network create --internal "$NET" >/dev/null
PG_IMAGE=$(docker inspect -f '{{.Config.Image}}' "$LIVE_DB")
PG_USER=$(sed -n 's/^POSTGRES_USER=//p' "$ENVF")
PG_DB=$(sed -n 's/^POSTGRES_DB=//p' "$ENVF")
PG_PASS=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$ENVF")
docker run -d --name "$DB" --network "$NET" --tmpfs /var/lib/postgresql/data:rw,size=1g \
  -e POSTGRES_USER="$PG_USER" -e POSTGRES_DB="$PG_DB" -e POSTGRES_PASSWORD="$PG_PASS" \
  "$PG_IMAGE" >/dev/null
# Ready only when it answers over TCP. The image first runs a temporary
# server for its init scripts that listens on the socket alone, then
# restarts: a socket check passes in that window and the next command
# finds no server (seen on the server, 3 November 2026).
READY=0
for i in $(seq 1 60); do
  if docker exec "$DB" psql -h 127.0.0.1 -U "$PG_USER" -d "$PG_DB" -Atc 'SELECT 1' >/dev/null 2>&1; then READY=1; break; fi
  sleep 1
done
[ "$READY" = 1 ] || { echo "The throwaway database did not come up."; docker logs --tail 20 "$DB"; exit 1; }
# Owners and grants are kept, so the facts checks mean on the copy what
# they mean live (some of them are about grants). The copy's user has the
# live owner's name; the other roles the dump grants to (mycongregation_facts)
# are created first, without login — the copy is never logged into by them.
ROLES=$(docker exec "$LIVE_DB" sh -c "psql -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> current_user\"" </dev/null)
for r in $ROLES; do
  docker exec "$DB" psql -q -U "$PG_USER" -d "$PG_DB" -c "CREATE ROLE \"$r\" NOLOGIN" >/dev/null
done
docker exec "$LIVE_DB" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' </dev/null \
  | docker exec -i "$DB" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" >/dev/null
COUNT_SQL="SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')"
LIVE_TABLES=$(docker exec "$LIVE_DB" sh -c "psql -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"$COUNT_SQL\"" </dev/null)
COPY_TABLES=$(docker exec "$DB" psql -At -U "$PG_USER" -d "$PG_DB" -c "$COUNT_SQL")
[ "$LIVE_TABLES" = "$COPY_TABLES" ] && ok "copy restored: $COPY_TABLES tables, same as live" \
  || bad "copy has $COPY_TABLES tables, live has $LIVE_TABLES"

# As the deploy does it (scripts/release-container.sh): the migrations in a
# container of their own, before the new server starts.
step "Migrations on the copy, before the new server"
one_off() {
  docker run --rm --network "$NET" --env-file "$ENVF" --memory 512m "${OWN_SECRETS[@]}" \
    -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e POSTGRES_SSL=false "$IMG" "$@" </dev/null
}
SHOWN=$(one_off npm run --silent migration:show:prod 2>/dev/null) || SHOWN=""
grep -q '\[X\]' <<< "$SHOWN" || { echo "  FAIL  the new image cannot tell what is pending on the copy"; exit 1; }
PENDING_NAMES=$(sed -n 's/^.*\[ \] *\([A-Za-z0-9_]*\).*$/\1/p' <<< "$SHOWN")
if [ -z "$PENDING_NAMES" ]; then
  ok "nothing pending"
else
  MIG_START=$(date +%s)
  # In RAM: an error of the database quotes the row it met.
  if one_off npm run --silent migration:run:prod > "$MIGLOG" 2>&1; then
    ok "applied in $(( $(date +%s) - MIG_START ))s: $(echo $PENDING_NAMES)"
  else
    # The class of the error only: its message may quote a row.
    bad "a migration failed on the copy: $(grep -oE '[A-Za-z]*Error|code: .[A-Z0-9]{5}' "$MIGLOG" | sort -u | tr '\n' ' ' || true)"
    exit 1
  fi
fi

# While the database is migrated, and until the new server is up, the server
# that is live NOW works on the new schema. It is tried here, with its own
# image, unless the release says it stops it first (@stops-old-server).
STOPS=0
for n in $PENDING_NAMES; do
  F=$(grep -lE "class $n( |$)" "$SRC"/src/migrations/*.ts | head -n 1 || true)
  if [ -n "$F" ] && grep -qE '^[[:space:]]*(/\*\*|\*|//)[[:space:]]*@stops-old-server:' "$F"; then STOPS=1; fi
done
if [ -n "$PENDING_NAMES" ] && [ "$STOPS" = 0 ] && [ "${REHEARSAL_SWEEP:-1}" != 0 ]; then
  step "The server that is live now, on the new schema"
  docker run -d --name "$OLD" --network "$NET" --env-file "$ENVF" --memory 512m "${OWN_SECRETS[@]}" \
    -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e POSTGRES_SSL=false \
    -e SMTP_HOST=smtp.rehearsal.invalid \
    "$(docker inspect -f '{{.Image}}' "$LIVE_APP")" >/dev/null
  OLD_UP=0
  for i in $(seq 1 90); do
    docker exec "$OLD" node -e 'require("http").get("http://127.0.0.1:3000/api/health",r=>process.exit(r.statusCode===200?0:1)).on("error",()=>process.exit(1))' 2>/dev/null && { OLD_UP=1; break; }
    sleep 1
  done
  set +e
  docker run --rm --init --name "$SWEEP" --network "$NET" --env-file "$ENVF" --memory 640m "${OWN_SECRETS[@]}" \
    -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e POSTGRES_SSL=false \
    -e SMTP_HOST=smtp.rehearsal.invalid -e SWEEP_TARGET="http://$OLD:3000" -e SWEEP_JOBS=0 \
    --mount "type=bind,src=$SRC/scripts/rehearsal-sweep.cjs,dst=/sweep/rehearsal-sweep.cjs,readonly" \
    --entrypoint node "$IMG" /sweep/rehearsal-sweep.cjs
  OLD_RC=$?
  set -e
  if [ "$OLD_UP" = 0 ]; then bad "the old server does not start on the new schema: mark the migration @stops-old-server"
  elif [ "$OLD_RC" = 0 ]; then ok "the old server lives with the new schema"
  elif [ "$OLD_RC" = 1 ]; then bad "the old server fails on the new schema (listed above): mark the migration @stops-old-server"
  else bad "the old server could not be tried on the new schema: the sweep stopped with exit $OLD_RC"; fi
  docker rm -f "$OLD" >/dev/null 2>&1 || true
fi

step "The new release, running on the copy"
docker run -d --name "$APP" --network "$NET" --env-file "$ENVF" --memory 512m \
  "${EXTRA_ENV[@]}" "${OWN_SECRETS[@]}" \
  -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e POSTGRES_SSL=false \
  -e SMTP_HOST=smtp.rehearsal.invalid \
  "$IMG" >/dev/null
[ ${#EXTRA_ENV[@]} -gt 0 ] && echo "  with  ${REHEARSAL_ENV} (rehearsal only)"
UP=0
for i in $(seq 1 90); do
  if docker exec "$APP" node -e 'require("http").get("http://127.0.0.1:3000/api/health",r=>process.exit(r.statusCode===200?0:1)).on("error",()=>process.exit(1))' 2>/dev/null; then
    UP=1; break
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$APP")" != true ]; then break; fi
  sleep 1
done
if [ "$UP" = 1 ]; then ok "started and answers /api/health after ${i}s"; else
  bad "did not start"; docker logs --tail 40 "$APP" 2>&1 | sed 's/^/        /'; exit 1
fi

# A command that failed would also print no "[ ]" — so the applied ones
# ("[X]") must be there before "none pending" is believed.
MIGS=$(docker exec "$APP" npm run --silent migration:show:prod 2>&1 || true)
APPLIED=$(printf '%s\n' "$MIGS" | grep -c '\[X\]' || true)
PENDING=$(printf '%s\n' "$MIGS" | grep -c '\[ \]' || true)
if [ "$APPLIED" -gt 0 ] && [ "$PENDING" = 0 ]; then ok "migrations: $APPLIED applied, none pending"
else bad "migrations: $APPLIED applied, $PENDING pending (or the check could not run)"; fi

FACTS_SQL='SELECT check_name, value, expect_zero FROM facts.after_deploy()'
if FACTS=$(docker exec "$DB" psql -At -F '|' -U "$PG_USER" -d "$PG_DB" -c "$FACTS_SQL" 2>&1); then
  BROKEN=$(printf '%s\n' "$FACTS" | awk -F'|' '$3=="t" && $2!="0" {print $1}')
  RULES=$(printf '%s\n' "$FACTS" | awk -F'|' '$3=="t"' | wc -l | tr -d ' ')
  [ -z "$BROKEN" ] && ok "facts on the copy: all $RULES rules hold" || bad "facts broken on the copy: $BROKEN"
else
  bad "facts could not run on the copy: $(printf '%s' "$FACTS" | head -n 1)"
fi

COL=$(docker exec "$DB" psql -At -U "$PG_USER" -d "$PG_DB" -c \
  "SELECT column_name FROM information_schema.columns WHERE table_name='users' AND column_name IN ('password_hash','passwordHash') LIMIT 1")
if [ -n "$COL" ]; then
  N=$(docker exec "$DB" psql -At -U "$PG_USER" -d "$PG_DB" -c "SELECT count(*) FROM users WHERE \"$COL\" IS NOT NULL")
  # Real hashes, checked inside the rehearsal container against a password
  # nobody has; only true/false counts come out.
  RES=$(docker exec "$DB" psql -At -U "$PG_USER" -d "$PG_DB" -c "SELECT \"$COL\" FROM users WHERE \"$COL\" IS NOT NULL" \
    | docker exec -i "$APP" node -e '
        const b = require("bcrypt"); let n = 0, wrongOk = 0, bad = 0;
        require("readline").createInterface({ input: process.stdin }).on("line", h => {
          n++; try { if (b.compareSync("rehearsal-not-a-password", h)) wrongOk++; } catch { bad++; }
        }).on("close", () => console.log(n + " " + wrongOk + " " + bad));')
  read -r CHECKED ACCEPTED BROKENH <<< "$RES"
  if [ "$CHECKED" = "$N" ] && [ "$ACCEPTED" = 0 ] && [ "$BROKENH" = 0 ]; then
    ok "bcrypt read all $N real password hashes and rejected a wrong password for each"
  else
    bad "bcrypt on real hashes: $CHECKED of $N read, $ACCEPTED accepted a wrong password, $BROKENH unreadable"
  fi
else
  bad "no password column found on users"
fi

# What the retention rules would remove, row by row, and the removal itself
# compared table by table (scripts/retention-inventory.cjs). Before the sweep:
# the sweep's own night job would remove the rows first. Only on request.
if [ "${REHEARSAL_INVENTORY:-0}" = 1 ]; then
  step "Retention inventory: every row the rules would remove (on the copy)"
  if [ ! -f "$SRC/scripts/retention-inventory.cjs" ]; then
    bad "${REF} has no scripts/retention-inventory.cjs"
  else
    set +e
    docker run --rm --init --name "$SWEEP" --network "$NET" --env-file "$ENVF" --memory 640m \
      "${EXTRA_ENV[@]}" "${OWN_SECRETS[@]}" \
      -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e POSTGRES_SSL=false \
      -e SMTP_HOST=smtp.rehearsal.invalid \
      --mount "type=bind,src=$SRC/scripts/retention-inventory.cjs,dst=/sweep/retention-inventory.cjs,readonly" \
      --entrypoint node "$IMG" /sweep/retention-inventory.cjs
    INV_RC=$?
    set -e
    case "$INV_RC" in
      0) ok "inventory clean" ;;
      1) bad "the inventory found problems (listed above)" ;;
      *) bad "the inventory stopped with exit $INV_RC" ;;
    esac
  fi
fi

if [ "${REHEARSAL_SWEEP:-1}" != 0 ]; then
  step "Sweep: every GET route under every role, every scheduled job once (on the copy)"
  # Its own container from the same image, on the same isolated network: the
  # rehearsal app keeps its memory limit, and the jobs run in a second copy
  # of the app whose scheduler is stopped first.
  if [ ! -f "$SRC/scripts/rehearsal-sweep.cjs" ]; then
    bad "${REF} has no scripts/rehearsal-sweep.cjs — rehearse a branch that has it, or REHEARSAL_SWEEP=0"
  else
    set +e
    docker run --rm --init --name "$SWEEP" --network "$NET" --env-file "$ENVF" --memory 640m \
      "${EXTRA_ENV[@]}" "${OWN_SECRETS[@]}" \
      -e POSTGRES_HOST="$DB" -e POSTGRES_PORT=5432 -e POSTGRES_SSL=false \
      -e SMTP_HOST=smtp.rehearsal.invalid \
      -e SWEEP_TARGET="http://$APP:3000" \
      --mount "type=bind,src=$SRC/scripts/rehearsal-sweep.cjs,dst=/sweep/rehearsal-sweep.cjs,readonly" \
      --entrypoint node "$IMG" /sweep/rehearsal-sweep.cjs
    SWEEP_RC=$?
    set -e
    case "$SWEEP_RC" in
      0) ok "sweep clean" ;;
      1) bad "the sweep found failures (listed above)" ;;
      2|3) bad "the sweep could not run to the end (reason above)" ;;
      137) bad "the sweep was killed (out of memory?)" ;;
      *) bad "the sweep stopped with exit $SWEEP_RC" ;;
    esac
  fi
fi

# A where that met a null or undefined (TypeORM 1.x's rule, when it is on):
# only the property is printed — the rest of such a line may name a person.
WHERE_HITS=$(docker logs "$APP" 2>&1 | sed -n "s/.*\(Null\|Undefined\) value encountered in \(property\|nested relation\) '\([^']*\)'.*/\1 \3/p" | sort | uniq -c || true)
if [ -n "$WHERE_HITS" ]; then
  bad "where met an empty value in the rehearsal app:"
  printf '%s\n' "$WHERE_HITS" | sed 's/^/        /'
fi

MEM=$(docker stats --no-stream --format '{{.MemUsage}}' "$APP")
ok "memory now: $MEM (limit as in production)"

# Error lines, by kind only — the messages themselves may name people.
ERRS=$(docker logs "$APP" 2>&1 | grep -E '\bERROR\b' || true)
if [ -z "$ERRS" ]; then
  ok "no ERROR lines in the log"
else
  echo "  note  $(printf '%s\n' "$ERRS" | wc -l) ERROR line(s); by source:"
  printf '%s\n' "$ERRS" | sed -n 's/.*ERROR[^[]*\[\([^]]*\)\].*/\1/p' | sort | uniq -c | sed 's/^/        /'
fi

echo ""
if [ "$FAILED" = 0 ]; then
  echo "REHEARSAL PASSED for ${SHA:0:7}. Production was not touched."
else
  echo "REHEARSAL FAILED for ${SHA:0:7}. Production was not touched."
  exit 1
fi
