#!/bin/bash
# Daily encrypted database backups for 30sec and mycongregation (03:00, cron).
#
# Moved into the repository on 29 November 2026 from /root/backup-db.sh, where
# it had lived since June with no history and no tests. What it does is the
# same; what is new is how long copies live (R-20, R-21: 30 days everywhere,
# on this server AND on the Storage Box), and that the box is pruned at all.
#
# Each database: pg_dump → gzip → gpg to the PUBLIC key of "mycongregation
# backups". Only the offline private key (Lionel's) decrypts. The copy is
# then sent to the Hetzner Storage Box and proved to have arrived byte for
# byte (rsync -c, empty output = identical).
#
# How long a copy lives, per project (KEEP_DAYS_<label>):
#   - older than that is removed — here and on the box;
#   - but never below the newest KEEP_AT_LEAST copies of that project, so
#     if the nightly copies ever stop, pruning cannot eat the last ones;
#   - age is read from the file NAME (label_YYYYMMDD_HHMMSS…), the same on
#     both sides: the box's shell gives names, not dates;
#   - a project whose KEEP_DAYS is empty keeps its box history whole and
#     its local copies LOCAL_DAYS_DEFAULT days (what it did before).
#
# NOTHING about the box may stop the run: an unreachable box costs neither
# the local copy, nor the local pruning, nor the final log line.
#
# PRUNE_DRY_RUN=1 lists what would be removed, removes nothing.
#
# Test hooks (all optional): BACKUP_DIR, NOW (epoch seconds), DUMP_CMD
# (writes a dump of $LABEL to stdout), ENCRYPT_CMD (stdin → file "$OUT"),
# OFFSITE_SEND_CMD / OFFSITE_CHECK_CMD (get "$FILE"), OFFSITE_LS_CMD (prints
# the box's file names), OFFSITE_RM_CMD (reads names to remove on stdin),
# LOGGER_CMD (gets the line as "$LINE").
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
GPG_RECIPIENT="${GPG_RECIPIENT:-backup@mycongregation.org}"
NOW="${NOW:-$(date +%s)}"
TIMESTAMP=$(date -d "@$NOW" +%Y%m%d_%H%M%S)
LOG="$BACKUP_DIR/backup.log"

# R-20 / R-21 (28 November 2026): 30 days everywhere.
KEEP_DAYS_mycongregation="${KEEP_DAYS_mycongregation-30}"
# 30sec: not decided yet — empty keeps what it did before.
KEEP_DAYS_30sec="${KEEP_DAYS_30sec-}"
LOCAL_DAYS_DEFAULT="${LOCAL_DAYS_DEFAULT:-14}"
KEEP_AT_LEAST="${KEEP_AT_LEAST:-7}"

OFFSITE_USER=u650958
OFFSITE_HOST=u650958.your-storagebox.de
OFFSITE_PORT=23
OFFSITE_KEY=/root/.ssh/storagebox
OFFSITE_DIR=backups
SSH_CMD="ssh -p $OFFSITE_PORT -i $OFFSITE_KEY -o BatchMode=yes -o ConnectTimeout=20"
REMOTE="$OFFSITE_USER@$OFFSITE_HOST"

mkdir -p "$BACKUP_DIR"

log() { echo "$(date -d "@$NOW" '+%Y-%m-%d %H:%M:%S'): $*" >> "$LOG"; }
say() {
  if [ -n "${LOGGER_CMD:-}" ]; then LINE="$1" sh -c "$LOGGER_CMD"
  else logger -t backup-db "$1"; fi
}

dump() {
  if [ -n "${DUMP_CMD:-}" ]; then LABEL="$4" sh -c "$DUMP_CMD"
  else docker exec "$1" pg_dump -U "$2" "$3" </dev/null; fi
}
encrypt() {
  if [ -n "${ENCRYPT_CMD:-}" ]; then OUT="$1" sh -c "$ENCRYPT_CMD"
  else gpg --batch --yes --trust-model always --encrypt \
         --recipient "$GPG_RECIPIENT" --output "$1"; fi
}

# ---- Offsite: Hetzner Storage Box (since 14 August 2026) -------------------
send() {
  if [ -n "${OFFSITE_SEND_CMD:-}" ]; then FILE="$1" sh -c "$OFFSITE_SEND_CMD"
  else rsync -a -e "$SSH_CMD" "$1" "$REMOTE:$OFFSITE_DIR/" >/dev/null 2>&1; fi
}
check() {
  if [ -n "${OFFSITE_CHECK_CMD:-}" ]; then FILE="$1" sh -c "$OFFSITE_CHECK_CMD"
  else rsync -n -c -i -e "$SSH_CMD" "$1" "$REMOTE:$OFFSITE_DIR/" 2>&1; fi
}
remote_ls() {
  if [ -n "${OFFSITE_LS_CMD:-}" ]; then sh -c "$OFFSITE_LS_CMD"
  else $SSH_CMD "$REMOTE" ls "$OFFSITE_DIR" </dev/null; fi
}
# Names on stdin. The box's shell has no pipes and no «;», but sftp in batch
# mode takes one «rm» per line over a single connection; «-rm» goes on past a
# name already gone (plain «rm» would abort the batch there).
remote_rm() {
  if [ -n "${OFFSITE_RM_CMD:-}" ]; then sh -c "$OFFSITE_RM_CMD"
  else sed "s#^#-rm $OFFSITE_DIR/#" \
         | sftp -P "$OFFSITE_PORT" -i "$OFFSITE_KEY" -o BatchMode=yes \
             -o ConnectTimeout=20 -b - "$REMOTE" >/dev/null 2>&1; fi
}

# Sends one encrypted file and PROVES it arrived: «rsync returned 0» and
# «the copy is there and whole» are different claims; on the day of a
# restore only the second one counts.
offsite() {
  local file="$1" label="$2" diff
  if ! send "$file"; then
    log "FAIL ${label}: offsite send failed"
    say "offsite ${label}: SEND FAILED - local copy is intact"
    return 0
  fi
  diff=$(check "$file" || echo differs)
  if [ -n "$diff" ]; then
    log "FAIL ${label}: offsite copy differs after send"
    say "offsite ${label}: MISMATCH after send"
  else
    log "OK   ${label}: offsite verified"
    say "offsite ${label}: OK $(basename "$file")"
  fi
  return 0
}

# dump_db <container> <pg_user> <pg_db> <label>
dump_db() {
  local container="$1" user="$2" db="$3" label="$4"
  local out="$BACKUP_DIR/${label}_${TIMESTAMP}.sql.gz.gpg"
  if dump "$container" "$user" "$db" "$label" | gzip | encrypt "$out"; then
    local size
    size=$(stat -c%s "$out" 2>/dev/null || echo '?')
    log "OK   ${label}: $(basename "$out") (${size} bytes)"
    say "${label}: OK $(basename "$out") (${size} bytes)"
    offsite "$out" "$label"
  else
    # A failed dump leaves a file of a few bytes with a good name: it would
    # count among the newest copies and push good ones out (review, 29
    # November 2026).
    rm -f "$out"
    log "FAIL ${label}: dump/encrypt failed"
    return 1
  fi
}

# Of the names on stdin, those of <label> past <days> days, never touching
# the newest $KEEP_AT_LEAST. Only names made by this script are considered.
past_their_time() {
  local label="$1" days="$2" cutoff
  cutoff=$(date -d "@$(( NOW - days * 86400 ))" +%Y%m%d_%H%M%S)
  grep -E "^${label}_[0-9]{8}_[0-9]{6}\.sql\.gz\.gpg$" \
    | sort -r \
    | tail -n +"$(( KEEP_AT_LEAST + 1 ))" \
    | while IFS= read -r name; do
        stamp=${name#"${label}_"}; stamp=${stamp%.sql.gz.gpg}
        if [[ "$stamp" < "$cutoff" ]]; then printf '%s\n' "$name"; fi
      done
}

prune_local() {
  local label="$1" days="$2" old n
  old=$(ls -1 "$BACKUP_DIR" | past_their_time "$label" "$days" || true)
  n=$(printf '%s' "$old" | grep -c . || true)
  if [ "${PRUNE_DRY_RUN:-0}" = 1 ]; then
    [ -n "$old" ] && printf '%s\n' "$old" | sed "s/^/would remove here: /"
    return 0
  fi
  [ -n "$old" ] && printf '%s\n' "$old" | sed "s#^#$BACKUP_DIR/#" | xargs -r rm -f
  [ "$n" -gt 0 ] && log "OK   ${label}: removed ${n} local copies older than ${days} days"
  return 0
}

# Never stops the run: a box that cannot be read or written is told and left.
prune_offsite() {
  local label="$1" days="$2" names old n mine after left
  if ! names=$(remote_ls 2>/dev/null); then
    if [ "${PRUNE_DRY_RUN:-0}" = 1 ]; then
      echo "offsite ${label}: the box could not be listed"
      return 0
    fi
    log "FAIL ${label}: offsite list failed, nothing pruned"
    say "offsite prune ${label}: LIST FAILED"
    return 0
  fi
  mine=$(printf '%s\n' "$names" | grep -cE "^${label}_[0-9]{8}_[0-9]{6}\.sql\.gz\.gpg$" || true)
  old=$(printf '%s\n' "$names" | past_their_time "$label" "$days" || true)
  n=$(printf '%s' "$old" | grep -c . || true)
  if [ "${PRUNE_DRY_RUN:-0}" = 1 ]; then
    [ -n "$old" ] && printf '%s\n' "$old" | sed "s/^/would remove offsite: /"
    echo "offsite ${label}: ${n} of ${mine} would go"
    return 0
  fi
  # A box that answers but holds none of this project's copies: either the
  # listing reads differently than expected, or nothing was ever sent.
  # Either way the 30 days are not kept by this run, so it is said.
  if [ "${mine:-0}" -eq 0 ]; then
    log "FAIL ${label}: offsite list holds none of its copies"
    say "offsite prune ${label}: LIST EMPTY"
    return 0
  fi
  [ "$n" -eq 0 ] && return 0
  if ! printf '%s\n' "$old" | remote_rm; then
    log "FAIL ${label}: offsite prune failed"
    say "offsite prune ${label}: RM FAILED"
    return 0
  fi
  # Proof, as for sending: read the box again. A box that cannot be read
  # proves nothing — that is said too, never «OK».
  if ! after=$(remote_ls 2>/dev/null); then
    log "FAIL ${label}: offsite prune not proved, the box could not be listed"
    say "offsite prune ${label}: PROOF FAILED"
    return 0
  fi
  left=$(printf '%s\n' "$after" | grep -cxF -f <(printf '%s\n' "$old") || true)
  if [ "${left:-0}" -gt 0 ]; then
    log "FAIL ${label}: offsite prune left ${left} of ${n}"
    say "offsite prune ${label}: LEFT ${left} of ${n}"
  else
    log "OK   ${label}: offsite removed ${n} copies older than ${days} days"
    say "offsite prune ${label}: OK removed ${n}"
  fi
  return 0
}

rc=0
if [ "${PRUNE_DRY_RUN:-0}" != 1 ]; then
  dump_db 30sec-postgres          sec30user           sec30db           30sec          || rc=1
  dump_db mycongregation-postgres mycongregation_user mycongregation_db mycongregation || rc=1
fi

for label in 30sec mycongregation; do
  keep_var="KEEP_DAYS_${label}"
  days="${!keep_var}"
  prune_local "$label" "${days:-$LOCAL_DAYS_DEFAULT}"
  [ -n "$days" ] && prune_offsite "$label" "$days"
done

[ "${PRUNE_DRY_RUN:-0}" = 1 ] && exit 0

if [ "$rc" -ne 0 ]; then
  log "Backup run finished WITH ERRORS"
  say "Backup run finished WITH ERRORS"
else
  log "Backup run finished OK"
  say "Backup run finished OK"
fi
exit $rc
