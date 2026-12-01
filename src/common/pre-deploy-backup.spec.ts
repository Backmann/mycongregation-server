/**
 * scripts/pre-deploy-backup.sh against a fake machine (29 November 2026).
 *
 * It runs inside every deploy: a copy that cannot be made stops the deploy.
 * Since R-20 it keeps 30 days of copies, never fewer than the newest seven.
 * The dump is a stub; gpg is real, with a throwaway key made per run.
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'pre-deploy-backup.sh');
const NOW = Date.UTC(2026, 10, 29, 14, 0, 0) / 1000;
const DUMP =
  'echo "-- dump"; echo "-- PostgreSQL database dump complete"; echo; echo';

let dir: string;
let key: string;
const gnupg = () => join(dir, 'gnupg');
const copies = () => join(dir, 'pre-deploy');

function gpg(...args: string[]) {
  const r = spawnSync('gpg', ['--batch', '--passphrase', '', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GNUPGHOME: gnupg() },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}

/** «mycongregation-YYYYMMDDTHHMMSSZ-<sha>.sql.gz.gpg», <daysAgo> days back. */
function name(daysAgo: number, sha = 'abc1234'): string {
  const d = new Date((NOW - daysAgo * 86400) * 1000).toISOString();
  return `mycongregation-${d.slice(0, 19).replace(/[-:]/g, '')}Z-${sha}.sql.gz.gpg`;
}

function run(env: Record<string, string> = {}) {
  return spawnSync('bash', [SCRIPT, 'f00dcafe1234'], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GNUPGHOME: gnupg(),
      BACKUP_DIR: copies(),
      BACKUP_KEY: key,
      NOW: String(NOW),
      DUMP_CMD: DUMP,
      ...env,
    },
  });
}

const kept = () =>
  readdirSync(copies())
    .filter((f) => f.startsWith('mycongregation-'))
    .sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pre-deploy-'));
  mkdirSync(gnupg(), { mode: 0o700 });
  mkdirSync(copies());
  gpg(
    '--quick-gen-key',
    'test <t@example.invalid>',
    'ed25519',
    'cert',
    'never',
  );
  key = gpg('--with-colons', '--list-keys')
    .split('\n')
    .find((l) => l.startsWith('fpr:'))!
    .split(':')[9];
  gpg('--quick-add-key', key, 'cv25519', 'encr', 'never');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('pre-deploy-backup.sh', () => {
  it('makes the copy, encrypted to the key, and says so', () => {
    const r = run();
    expect(r.stdout).toMatch(
      /PRE-DEPLOY BACKUP: OK mycongregation-20261129T140000Z-f00dcaf/,
    );
    expect(r.status).toBe(0);
    expect(kept()).toEqual([
      'mycongregation-20261129T140000Z-f00dcaf.sql.gz.gpg',
    ]);
  });

  it('a slow machine does not lose the end marker (30 November 2026)', () => {
    // The end marker was read by `tail` in a process substitution, and a
    // bare `wait` does not reliably wait for one: on a busy CI runner the
    // marker file was still empty, and a whole dump was called «cut short».
    // A `tail` that takes its time makes that race certain.
    const slow = join(dir, 'slow-bin');
    mkdirSync(slow);
    const real = spawnSync('bash', ['-c', 'command -v tail'], {
      encoding: 'utf8',
    }).stdout.trim();
    writeFileSync(
      join(slow, 'tail'),
      `#!/bin/bash\nsleep 0.5\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    for (let i = 0; i < 3; i++) {
      const r = run({ PATH: `${slow}:${process.env.PATH}` });
      expect(r.stdout).toContain('PRE-DEPLOY BACKUP: OK');
      expect(r.status).toBe(0);
    }
  });

  it('no server script reads a process substitution back (they are not waited for)', () => {
    const dirOf = join(__dirname, '..', '..', 'scripts');
    const offenders = readdirSync(dirOf)
      .filter((f) => f.endsWith('.sh'))
      .filter((f) =>
        readFileSync(join(dirOf, f), 'utf8')
          .split('\n')
          .some((l) => !l.trimStart().startsWith('#') && />\(/.test(l)),
      );
    expect(offenders).toEqual([]);
  });

  it('keeps 30 days of copies', () => {
    for (let d = 1; d <= 60; d++) writeFileSync(join(copies(), name(d)), 'x');

    expect(run().status).toBe(0);

    // Tonight's and the 30 days before it.
    expect(kept()).toHaveLength(31);
    expect(kept()[0]).toBe(name(30));
  });

  it('a quiet month leaves the newest seven, however old', () => {
    for (let d = 40; d < 50; d++) writeFileSync(join(copies(), name(d)), 'x');

    expect(run().status).toBe(0);

    // Today's copy and the six newest before it.
    expect(kept()).toHaveLength(7);
    expect(kept()[0]).toBe(name(45));
  });

  it('leaves what it did not make', () => {
    const strangers = [
      'notes.txt',
      'mycongregation-20200101T000000Z-x.sql.gz.gpg.partial',
    ];
    for (const s of strangers) writeFileSync(join(copies(), s), 'x');
    for (let d = 40; d < 60; d++) writeFileSync(join(copies(), name(d)), 'x');

    expect(run().status).toBe(0);

    expect(readdirSync(copies())).toEqual(expect.arrayContaining(strangers));
  });

  it('a dump cut short stops the deploy and keeps the old copies', () => {
    for (let d = 40; d < 60; d++) writeFileSync(join(copies(), name(d)), 'x');

    const r = run({ DUMP_CMD: 'echo "-- dump"' });

    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('no end marker');
    expect(kept()).toHaveLength(20);
  });
});
