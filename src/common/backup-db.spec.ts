/**
 * scripts/backup-db.sh against a fake machine (29 November 2026).
 *
 * The nightly copy moved into the repository and learned to prune (R-20,
 * R-21: 30 days here and on the Storage Box). Every outside command is
 * replaced through the environment: the database, gpg, the box (a folder
 * here) and the system journal. Pruning is irreversible on the real box, so
 * each rule that guards it is staged on purpose.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'backup-db.sh');
/** 29 November 2026, 03:00 UTC — the night the run is staged on. */
const NOW = Date.UTC(2026, 10, 29, 3, 0, 0) / 1000;

let dir: string;
const local = () => join(dir, 'backups');
const box = () => join(dir, 'box');
const journal = () =>
  existsSync(join(dir, 'journal.txt'))
    ? readFileSync(join(dir, 'journal.txt'), 'utf8').trim().split('\n')
    : [];

/** «label_YYYYMMDD_030001.sql.gz.gpg», <daysAgo> days before the run. */
function name(label: string, daysAgo: number): string {
  const d = new Date((NOW - daysAgo * 86400) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
  return `${label}_${day}_030001.sql.gz.gpg`;
}

/** One copy a night for <days> nights, in the given folder. */
function nights(where: string, label: string, days: number, from = 1): void {
  for (let i = from; i < from + days; i++)
    writeFileSync(join(where, name(label, i)), `copy ${i}`);
}

function run(env: Record<string, string> = {}) {
  return spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      TZ: 'UTC',
      NOW: String(NOW),
      BACKUP_DIR: local(),
      DUMP_CMD:
        'echo "-- dump of $LABEL"; echo "-- PostgreSQL database dump complete"',
      ENCRYPT_CMD: 'cat > "$OUT"',
      OFFSITE_SEND_CMD: `cp "$FILE" '${box()}'/`,
      OFFSITE_CHECK_CMD: `cmp -s "$FILE" '${box()}'/"$(basename "$FILE")" || echo differs`,
      OFFSITE_LS_CMD: `ls -1 '${box()}'`,
      OFFSITE_RM_CMD: `while IFS= read -r n; do rm -f '${box()}'/"$n"; done`,
      LOGGER_CMD: `echo "$LINE" >> '${join(dir, 'journal.txt')}'`,
      ...env,
    },
  });
}

const kept = (where: string, label: string) =>
  readdirSync(where)
    .filter((f) => f.startsWith(`${label}_`))
    .sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'backup-db-'));
  mkdirSync(local());
  mkdirSync(box());
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('backup-db.sh', () => {
  it('makes both copies, sends them, and says so in the words the nightly check reads', () => {
    const r = run();
    expect(r.status).toBe(0);
    const tonight = (l: string) => `${l}_20261129_030000.sql.gz.gpg`;
    for (const l of ['30sec', 'mycongregation']) {
      expect(kept(local(), l)).toEqual([tonight(l)]);
      expect(kept(box(), l)).toEqual([tonight(l)]);
    }
    expect(journal()).toEqual([
      expect.stringMatching(
        /^30sec: OK 30sec_20261129_030000\.sql\.gz\.gpg \(\d+ bytes\)$/,
      ),
      'offsite 30sec: OK 30sec_20261129_030000.sql.gz.gpg',
      expect.stringMatching(
        /^mycongregation: OK mycongregation_20261129_030000/,
      ),
      'offsite mycongregation: OK mycongregation_20261129_030000.sql.gz.gpg',
      'Backup run finished OK',
    ]);
  });

  it('keeps 30 days of mycongregation here and on the box; 30sec as before', () => {
    for (const where of [local(), box()]) {
      nights(where, 'mycongregation', 60);
      nights(where, '30sec', 60);
    }

    expect(run().status).toBe(0);

    // mycongregation: tonight and the nights up to 30 days back.
    const days = (where: string) =>
      kept(where, 'mycongregation').map((f) => f.slice(15, 23));
    for (const where of [local(), box()]) {
      expect(days(where)).toHaveLength(31);
      expect(days(where)[0]).toBe('20261030');
    }
    // 30sec, undecided: 14 days here, its whole history on the box.
    expect(kept(local(), '30sec')).toHaveLength(15);
    expect(kept(box(), '30sec')).toHaveLength(61);
    expect(journal()).toContain('offsite prune mycongregation: OK removed 30');
  });

  it('when the copies stop, never takes the last ones', () => {
    // No copy tonight, and every copy left is past its time.
    nights(box(), 'mycongregation', 10, 50);
    nights(local(), 'mycongregation', 10, 50);

    const r = run({ DUMP_CMD: 'exit 1' });

    expect(r.status).toBe(1);
    expect(kept(box(), 'mycongregation')).toHaveLength(7);
    expect(kept(local(), 'mycongregation')).toHaveLength(7);
    // The newest seven good ones stay, here as on the box: a failed dump
    // leaves no file to push a good copy out.
    expect(kept(box(), 'mycongregation')[0]).toBe(name('mycongregation', 56));
    expect(kept(local(), 'mycongregation')[0]).toBe(name('mycongregation', 56));
    expect(kept(local(), 'mycongregation')).not.toContain(
      'mycongregation_20261129_030000.sql.gz.gpg',
    );
  });

  it('nights of failed dumps leave no files behind (review, 29 November 2026)', () => {
    nights(local(), 'mycongregation', 10, 40);
    for (let night = 0; night < 8; night++)
      run({ DUMP_CMD: 'exit 1', NOW: String(NOW + night * 86400) });
    expect(kept(local(), 'mycongregation')).toHaveLength(7);
    expect(kept(local(), 'mycongregation')[0]).toBe(name('mycongregation', 46));
  });

  it('touches only the names it makes itself', () => {
    nights(box(), 'mycongregation', 40);
    const strangers = [
      'mycongregation_20200101_030001.sql.gz.gpg.partial',
      'mycongregation-20200101T030001Z-abc1234.sql.gz.gpg',
      'notes.txt',
      'other_20200101_030001.sql.gz.gpg',
    ];
    for (const s of strangers) writeFileSync(join(box(), s), 'x');

    expect(run().status).toBe(0);

    for (const s of strangers) expect(existsSync(join(box(), s))).toBe(true);
  });

  it('an unreachable box costs neither the local copy nor the run', () => {
    nights(local(), 'mycongregation', 40);
    const r = run({
      OFFSITE_SEND_CMD: 'exit 1',
      OFFSITE_LS_CMD: 'exit 255',
    });

    expect(r.status).toBe(0);
    expect(kept(local(), 'mycongregation')).toHaveLength(31);
    expect(journal()).toEqual(
      expect.arrayContaining([
        'offsite mycongregation: SEND FAILED - local copy is intact',
        'offsite prune mycongregation: LIST FAILED',
        'Backup run finished OK',
      ]),
    );
  });

  it('says so when the box kept what it was told to remove', () => {
    nights(box(), 'mycongregation', 40);
    run({ OFFSITE_RM_CMD: 'cat >/dev/null' });
    expect(journal()).toContain('offsite prune mycongregation: LEFT 10 of 10');
  });

  it('never says OK when the box cannot be read back after removing', () => {
    nights(box(), 'mycongregation', 40);
    const calls = join(dir, 'ls-calls');
    run({
      OFFSITE_RM_CMD: 'cat >/dev/null',
      // The first listing answers, every later one fails.
      OFFSITE_LS_CMD: `n=$(cat '${calls}' 2>/dev/null || echo 0); echo $((n+1)) > '${calls}'; [ "$n" -lt 1 ] && ls -1 '${box()}' || exit 255`,
    });
    expect(journal()).toContain('offsite prune mycongregation: PROOF FAILED');
    expect(journal().join('\n')).not.toMatch(/prune mycongregation: OK/);
  });

  it("says so when the box holds none of the project's copies", () => {
    writeFileSync(join(box(), 'notes.txt'), 'x');
    run({ OFFSITE_SEND_CMD: 'exit 1' });
    expect(journal()).toContain('offsite prune mycongregation: LIST EMPTY');
  });

  it('a dry run writes nothing to the journal, even with the box away', () => {
    nights(local(), 'mycongregation', 40);
    const r = run({ PRUNE_DRY_RUN: '1', OFFSITE_LS_CMD: 'exit 255' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      'offsite mycongregation: the box could not be listed',
    );
    expect(journal()).toEqual([]);
    expect(existsSync(join(local(), 'backup.log'))).toBe(false);
  });

  it('a dry run lists what would go and removes nothing, makes nothing', () => {
    nights(local(), 'mycongregation', 40);
    nights(box(), 'mycongregation', 40);

    const r = run({ PRUNE_DRY_RUN: '1' });

    expect(r.status).toBe(0);
    expect(kept(local(), 'mycongregation')).toHaveLength(40);
    expect(kept(box(), 'mycongregation')).toHaveLength(40);
    expect(r.stdout).toContain(
      `would remove offsite: ${name('mycongregation', 31)}`,
    );
    expect(r.stdout).toContain(
      `would remove here: ${name('mycongregation', 40)}`,
    );
    expect(r.stdout).toContain('offsite mycongregation: 10 of 40 would go');
    expect(journal()).toEqual([]);
  });
});
