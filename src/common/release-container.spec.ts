/**
 * scripts/release-container.sh against a docker that only writes down what
 * it was asked (26 December 2026). The order is the whole point: the
 * database first, and an old server that is still there when that fails.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'release-container.sh');
const COMMIT = 'a'.repeat(40);
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'release-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'migrations'));
  writeFileSync(
    join(dir, 'migrations', '1-Plain.ts'),
    `export class Plain1 implements M { name = 'Plain1'; }`,
  );
  writeFileSync(
    join(dir, 'migrations', '2-Drops.ts'),
    `/** @stops-old-server: drops a column in use */
export class Drops2 implements M { name = 'Drops2'; }`,
  );
  const docker = join(dir, 'bin', 'docker');
  writeFileSync(
    docker,
    `#!/usr/bin/env bash
# Whatever is left on standard input would be swallowed: said, and so seen.
rest=$(cat); [ -z "$rest" ] || echo "STDIN $rest" >> "$LOG"
case "$*" in
  *migration:show:prod*)
    echo show >> "$LOG"
    if grep -q migrate "$LOG" && [ -n "$AFTER" ]; then printf "$AFTER"; else printf "$SHOWN"; fi
    exit "$SHOW_RC" ;;
  *migration:run:prod*) echo migrate >> "$LOG"; echo "$*" >> "$LOG.args"; sleep "$SLOW"; printf "$RAN"; exit "$RUN_RC" ;;
  "ps "*) ;; # no container of a migration is left
  *" logs "*) printf "$LOGS" ;;
  *"exec -T server wget"*) echo "{\\"commit\\":\\"$ANSWERS\\"}" ;;
  *) echo "$2" >> "$LOG" ;;
esac
`,
  );
  chmodSync(docker, 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function env(over: Record<string, string>): Record<string, string> {
  return {
    PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
    LOG: join(dir, 'log'),
    COMPOSE_DIR: dir,
    MIGRATIONS_DIR: join(dir, 'migrations'),
    HEALTH_TRIES: '2',
    HEALTH_PAUSE: '0',
    SHOWN: '[X] 1 Old0\\n',
    AFTER: '',
    SHOW_RC: '0',
    RUN_RC: '0',
    RAN: '',
    SLOW: '0',
    LOGS: '',
    ANSWERS: COMMIT,
    ...over,
  };
}

function release(over: Record<string, string> = {}) {
  const log = join(dir, 'log');
  const r = spawnSync('bash', [SCRIPT, COMMIT], {
    encoding: 'utf8',
    input: 'the rest of the deploy',
    env: env(over),
  });
  const did = existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n')
    : [];
  return { code: r.status, did, out: r.stdout + r.stderr };
}

describe('release-container.sh', () => {
  it('nothing pending: only the server is replaced', () => {
    expect(release()).toMatchObject({ code: 0, did: ['show', 'up'] });
  });

  it('pending: the database first, the old server serving meanwhile', () => {
    expect(release({ SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n' })).toMatchObject({
      code: 0,
      did: ['show', 'migrate', 'up'],
    });
  });

  it('a failed migration: the old server is not touched', () => {
    const r = release({ SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n', RUN_RC: '1' });
    expect(r).toMatchObject({ code: 1, did: ['show', 'migrate', 'show'] });
    expect(r.out).toMatch(/rolled back: the old server, the old schema/);
  });

  it('says what failed, and quotes nobody: the log is public', () => {
    const r = release({
      SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n',
      RUN_RC: '1',
      RAN: [
        'Migration "Plain1" failed, error: duplicate key',
        "  code: '23505',",
        "  detail: 'Key (email)=(anna@example.invalid) already exists.',",
        "  parameters: [ 'Anna' ],",
        "  constraint: 'uq_users_email',",
        '',
      ].join('\\n'),
    });
    expect(r.out).toMatch(/Migration "Plain1" failed/);
    expect(r.out).toMatch(/23505[\s\S]*uq_users_email/);
    expect(r.out).not.toMatch(/anna/i);
    const full = join(dir, 'release-migration.log');
    expect(readFileSync(full, 'utf8')).toMatch(/anna/);
    expect(statSync(full).mode & 0o077).toBe(0);
  });

  it('a marked one: stopped first, for all that are pending', () => {
    expect(
      release({ SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n[ ] Drops2\\n' }),
    ).toMatchObject({ code: 0, did: ['show', 'stop', 'migrate', 'up'] });
  });

  it('a marked one that fails: the old server is started again', () => {
    expect(
      release({ SHOWN: '[X] 1 Old0\\n[ ] Drops2\\n', RUN_RC: '1' }),
    ).toMatchObject({
      code: 1,
      did: ['show', 'stop', 'migrate', 'show', 'start'],
    });
  });

  it.each([
    ['the database does not answer', { SHOW_RC: '1' }],
    ['no applied one is listed', { SHOWN: 'nothing\\n' }],
    ['its file is not there', { SHOWN: '[X] 1 Old0\\n[ ] Ghost9\\n' }],
  ])('stops with the old server untouched when %s', (_, over) => {
    expect(release(over)).toMatchObject({ code: 1, did: ['show'] });
  });

  it('a server that answers as another commit is a failed deploy, and its log is not printed', () => {
    const r = release({
      ANSWERS: 'b'.repeat(40),
      LOGS: 'login refused for anna@example.invalid\\nQueryFailedError: x\\n',
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/DOES NOT ANSWER[\s\S]*1 QueryFailedError/);
    expect(r.out).not.toMatch(/anna/);
  });

  it('refuses a commit it could never recognise, before touching anything', () => {
    const r = spawnSync('bash', [SCRIPT, 'unknown'], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/Nothing was changed/);
  });

  it('only the docker client was lost, the migrations went through: goes on', () => {
    expect(
      release({
        SHOWN: '[X] 1 Old0\\n[ ] Drops2\\n',
        AFTER: '[X] 1 Old0\\n[X] 2 Drops2\\n',
        RUN_RC: '125',
      }),
    ).toMatchObject({
      code: 0,
      did: ['show', 'stop', 'migrate', 'show', 'up'],
    });
  });

  it('does not wait for a busy table behind which everybody else waits', () => {
    release({ SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n' });
    expect(readFileSync(join(dir, 'log.args'), 'utf8')).toMatch(
      /lock_timeout=5s/,
    );
  });

  // The review's worst case: ssh gone while the old server is stopped.
  it.each([
    ['goes through', '0', ['show', 'stop', 'migrate', 'up']],
    ['fails', '1', ['show', 'stop', 'migrate', 'show', 'start']],
  ])(
    'the connection is cut and the migration %s: a server runs in the end',
    async (_, RUN_RC, did) => {
      const log = join(dir, 'log');
      const child = spawn('bash', [SCRIPT, COMMIT], {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
        env: env({ SHOWN: '[X] 1 Old0\\n[ ] Drops2\\n', RUN_RC, SLOW: '2' }),
      });
      const done = () =>
        existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
      const until = async (what: () => boolean) => {
        for (let i = 0; i < 150 && !what(); i++)
          await new Promise((r) => setTimeout(r, 100));
      };
      await until(() => done().includes('migrate'));
      child.stdout.destroy();
      child.stderr.destroy();
      process.kill(-child.pid!, 'SIGHUP');
      await until(() => /up|start/.test(done().at(-1) ?? ''));
      expect(done()).toEqual(did);
    },
    20_000,
  );
});
