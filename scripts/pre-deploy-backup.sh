#!/usr/bin/env bash
# A copy of the live database taken right before a deploy touches it
# (3 November 2026).
#
# The nightly backup runs at 03:00. Without this, a migration that damaged
# data at 15:00 could only be undone back to 03:00 — twelve hours of the
# congregation's work lost. With it, the deploy can be undone to the minute
# before it started.
#
#   pre-deploy-backup.sh <commit>
#
# Called by the deploy AFTER the new image is built and BEFORE the running
# container is replaced or any migration runs — the last moment at which
# nothing has changed yet. If the copy cannot be made and verified, this
# exits non-zero and, under `set -e` in the deploy, the deploy stops there:
# the old server keeps running, untouched.
#
# The copy is encrypted to the same public key as the nightly backups
# ("mycongregation backups"); the private key is only on Lionel's PC. The
# plain dump never touches the disk: pg_dump → gzip → gpg in one pipe.
#
# Verified, not assumed:
#   - pg_dump wrote its own end marker, so the dump was not cut short;
#   - the file is non-empty and gpg lists it as encrypted to that key.
#     Judged by gpg's printed output, NOT its exit code: --list-packets also
#     tries to decrypt and always exits non-zero where no secret key exists
#     (the trap that made verify-backup.sh fail silently from June to July).
#
# Keeps 30 days of copies in $DIR (R-20, 28 November 2026: 30 days
# everywhere), and never fewer than the newest $KEEP_AT_LEAST (default 7) —
# a quiet month without deploys must not leave none. Age is read from the
# name. (Until 29 November 2026 it kept the newest 30, however old.)
#
# Test hooks: PG_CONTAINER, BACKUP_DIR, BACKUP_KEY, KEEP_DAYS, KEEP_AT_LEAST,
# NOW (epoch seconds), and DUMP_CMD (a command that writes a dump to stdout,
# replacing the docker exec).
set -euo pipefail

COMMIT="${1:-unknown}"
CONTAINER="${PG_CONTAINER:-mycongregation-postgres}"
DIR="${BACKUP_DIR:-/root/backups/pre-deploy}"
KEY="${BACKUP_KEY:-5E3D1B4D88584B4A}"
KEEP_DAYS="${KEEP_DAYS:-30}"
KEEP_AT_LEAST="${KEEP_AT_LEAST:-7}"
NOW="${NOW:-$(date +%s)}"

mkdir -p "$DIR"
chmod 700 "$DIR"

stamp=$(date -u -d "@$NOW" +%Y%m%dT%H%M%SZ)
file="$DIR/mycongregation-$stamp-${COMMIT:0:7}.sql.gz.gpg"
tmp="$file.partial"
tail_file=$(mktemp)
trap 'rm -f "$tmp" "$tail_file"' EXIT

dump() {
  if [ -n "${DUMP_CMD:-}" ]; then
    sh -c "$DUMP_CMD"
  else
    # No -i: nothing is sent in (see facts.sh — stdin is the deploy script).
    docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' </dev/null
  fi
}

# The end marker is the last lines of the dump: comments, no data. They
# are kept by a stage OF the pipeline, which has finished when the pipeline
# has — not by `tee >(tail …)`: a bare `wait` does not reliably wait for a
# process substitution, and on a busy machine the marker file was read
# still empty, calling a whole dump «cut short» (CI, 30 November 2026).
dump \
  | awk -v out="$tail_file" '
      { print; last[NR % 5] = $0 }
      END {
        for (i = NR - 4; i <= NR; i++) if (i > 0) print last[i % 5] > out
        close(out)
      }' \
  | gzip \
  | gpg --batch --yes --quiet --trust-model always --recipient "$KEY" --encrypt --output "$tmp"

if ! grep -q 'PostgreSQL database dump complete' "$tail_file"; then
  echo "PRE-DEPLOY BACKUP FAILED: the dump has no end marker — it was cut short."
  exit 1
fi
if [ ! -s "$tmp" ]; then
  echo "PRE-DEPLOY BACKUP FAILED: the encrypted file is empty."
  exit 1
fi
# The packet names the ENCRYPTION key's id, which is often a subkey of $KEY,
# not $KEY itself — so accept any key id that belongs to $KEY.
key_ids=$(gpg --batch --with-colons --list-keys "$KEY" | awk -F: '/^(pub|sub):/ { print $5 }')
packet_id=$(gpg --batch --list-packets "$tmp" 2>&1 | sed -n 's/.*pubkey enc packet.*keyid \([0-9A-Fa-f]*\).*/\1/p' | head -n 1 || true)
if [ -z "$packet_id" ] || ! printf '%s\n' "$key_ids" | grep -qix "$packet_id"; then
  echo "PRE-DEPLOY BACKUP FAILED: the file is not encrypted to key $KEY."
  exit 1
fi

mv "$tmp" "$file"
chmod 600 "$file"

# Past $KEEP_DAYS, beyond the newest $KEEP_AT_LEAST: only names made here.
cutoff=$(date -u -d "@$(( NOW - KEEP_DAYS * 86400 ))" +%Y%m%dT%H%M%SZ)
find "$DIR" -maxdepth 1 -type f -printf '%f\n' 2>/dev/null \
  | { grep -E '^mycongregation-[0-9]{8}T[0-9]{6}Z-[^/]*\.sql\.gz\.gpg$' || true; } \
  | sort -r \
  | tail -n +"$(( KEEP_AT_LEAST + 1 ))" \
  | while IFS= read -r old; do
      s=${old#mycongregation-}; s=${s%%-*}
      if [[ "$s" < "$cutoff" ]]; then rm -f "$DIR/$old"; fi
    done

echo "PRE-DEPLOY BACKUP: OK $(basename "$file") ($(du -h "$file" | cut -f1))"
