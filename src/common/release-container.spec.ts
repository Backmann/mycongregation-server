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
/** Every release begins so: the old image kept, built, the database copied. */
const KEPT = 'keep mycongregation-server:before-release';
const BEGUN = [KEPT, 'build', 'copy'];
const OLD_COMMIT = '0'.repeat(40);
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
  "ps "*) printf "$STILL_THERE" ;;
  "compose build "*) echo build >> "$LOG"; sleep "$SLOW_BUILD"; exit "$BUILD_RC" ;;
  "inspect -f {{.Image}} mycongregation-server") echo sha256:old ;;
  "inspect -f {{.Config.Image}} mycongregation-server") echo "$NAME" ;;
  *"{{.State.Status}}, "*) echo "running" ;;
  "inspect -f {{.RestartCount}} mycongregation-server") echo "$FELL" ;;
  "inspect -f {{.State.Status}} mycongregation-server") echo running ;;
  "tag sha256:old "*) echo "keep $3" >> "$LOG"; exit "$KEEP_RC" ;;
  "tag mycongregation-server:before-release"*" the-name") echo old-image >> "$LOG" ;;
  *" logs "*) printf "$LOGS" ;;
  *release-window/cli.js*) printf "$WINDOW" ;;
  *"exec -T server timeout 5 wget"*)
    # Who answers: the old one until the first «up», and after its image has
    # its name back; the new one in between.
    echo asked >> "$LOG.asked"
    if ! grep -q '^up' "$LOG" 2>/dev/null; then who="$OLD"
    elif grep -q old-image "$LOG"; then who="$OLD_AGAIN"
    else who="$ANSWERS"; fi
    # The first BUSY questions find the server busy.
    [ "$(wc -l < "$LOG.asked")" -gt "$BUSY" ] || exit 1
    [ -n "$who" ] || exit 1
    echo "{\\"commit\\":\\"$who\\"}" ;;
  "compose up "*) echo up >> "$LOG"; echo "$*" >> "$LOG.args"; [ "$UP_RC" = 0 ] || [ -e "$LOG.up" ] || { touch "$LOG.up"; exit "$UP_RC"; } ;;
  *) echo "$2" >> "$LOG" ;;
esac
`,
  );
  chmodSync(docker, 0o755);
  writeFileSync(join(dir, 'backup'), 'echo copy >> "$LOG"; exit "$COPY_RC"\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function env(over: Record<string, string>): Record<string, string> {
  return {
    PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
    LOG: join(dir, 'log'),
    COMPOSE_DIR: dir,
    MIGRATIONS_DIR: join(dir, 'migrations'),
    HEALTH_SECONDS: '1',
    HEALTH_PAUSE: '0.1',
    SHOWN: '[X] 1 Old0\\n',
    AFTER: '',
    SHOW_RC: '0',
    RUN_RC: '0',
    RAN: '',
    SLOW: '0',
    LOGS: '',
    ANSWERS: COMMIT,
    OLD: OLD_COMMIT,
    OLD_AGAIN: OLD_COMMIT,
    FELL: '0',
    UP_RC: '0',
    BUILD_RC: '0',
    SLOW_BUILD: '0',
    STILL_THERE: '',
    COPY_RC: '0',
    KEEP_RC: '0',
    NAME: 'the-name',
    BUSY: '0',
    WINDOW: 'quiet',
    BACKUP: join(dir, 'backup'),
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
    expect(release()).toMatchObject({ code: 0, did: [...BEGUN, 'show', 'up'] });
  });

  describe('while a meeting is held (29 December 2026)', () => {
    it('nothing is touched, and the deploy is red', () => {
      const r = release({ WINDOW: 'meeting' });
      expect(r).toMatchObject({ code: 1, did: [] });
      expect(r.out).toMatch(/again after the meeting/);
    });

    it('unless it is a repair that cannot wait', () => {
      expect(
        release({ WINDOW: 'meeting', DURING_A_MEETING: 'yes' }),
      ).toMatchObject({ code: 0, did: [...BEGUN, 'show', 'up'] });
    });

    it('a server that cannot tell holds nothing up', () => {
      expect(release({ WINDOW: '' })).toMatchObject({ code: 0 });
    });
  });

  it('pending: the database first, the old server serving meanwhile', () => {
    expect(release({ SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n' })).toMatchObject({
      code: 0,
      did: [...BEGUN, 'show', 'migrate', 'up'],
    });
  });

  it('a failed migration: the old server is not touched', () => {
    const r = release({ SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n', RUN_RC: '1' });
    expect(r).toMatchObject({
      code: 1,
      did: [...BEGUN, 'show', 'migrate', 'show', 'old-image'],
    });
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
    ).toMatchObject({
      code: 0,
      did: [...BEGUN, 'show', 'stop', 'migrate', 'up'],
    });
  });

  it('a marked one that fails: the old server is started again', () => {
    expect(
      release({ SHOWN: '[X] 1 Old0\\n[ ] Drops2\\n', RUN_RC: '1' }),
    ).toMatchObject({
      code: 1,
      did: [...BEGUN, 'show', 'stop', 'migrate', 'show', 'old-image', 'start'],
    });
  });

  it.each([
    ['the database does not answer', { SHOW_RC: '1' }],
    ['no applied one is listed', { SHOWN: 'nothing\\n' }],
    ['its file is not there', { SHOWN: '[X] 1 Old0\\n[ ] Ghost9\\n' }],
  ])('stops with the old server untouched when %s', (_, over) => {
    expect(release(over)).toMatchObject({
      code: 1,
      did: [...BEGUN, 'show', 'old-image'],
    });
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

  describe('the new server does not answer', () => {
    const silent = { ANSWERS: '' };

    it('the old one comes back, and the deploy is red all the same', () => {
      const r = release(silent);
      expect(r).toMatchObject({
        code: 1,
        did: [...BEGUN, 'show', 'up', 'old-image', 'up'],
      });
      expect(r.out).toMatch(/THE OLD SERVER IS BACK/);
    });

    it('also after a migration it can live with', () => {
      expect(
        release({ ...silent, SHOWN: '[X] 1 Old0\\n[ ] Plain1\\n' }),
      ).toMatchObject({
        code: 1,
        did: [...BEGUN, 'show', 'migrate', 'up', 'old-image', 'up'],
      });
    });

    it('never after a marked one: the old code cannot live with that schema', () => {
      const r = release({ ...silent, SHOWN: '[X] 1 Old0\\n[ ] Drops2\\n' });
      expect(r).toMatchObject({
        code: 1,
        did: [...BEGUN, 'show', 'stop', 'migrate', 'up'],
      });
      expect(r.out).toMatch(
        /SITE IS DOWN\. The old server is not brought back/,
      );
    });

    it('one that was silent before comes back too, and does not push out the last good one', () => {
      const r = release({ ...silent, OLD: '' });
      expect(r).toMatchObject({
        code: 1,
        did: [
          `${KEPT}-silent`,
          'build',
          'copy',
          'show',
          'up',
          'old-image',
          'up',
        ],
      });
      expect(r.out).toMatch(/THE OLD SERVER IS BACK/);
    });

    it('the old one was only busy for a moment: its commit is known', () => {
      const r = release({ ...silent, BUSY: '3' });
      expect(r.did[0]).toBe(KEPT);
      expect(r.out).toMatch(/Bringing the old server back \(0{40}\)/);
    });

    it('the container could not even be made', () => {
      expect(release({ ...silent, UP_RC: '1' })).toMatchObject({
        code: 1,
        did: [...BEGUN, 'show', 'up', 'old-image', 'up'],
      });
    });

    it('but if it answers after all, it stays', () => {
      expect(release({ UP_RC: '1' })).toMatchObject({ code: 0 });
    });

    it('starts neither through the health of the database', () => {
      release(silent);
      const ups = readFileSync(join(dir, 'log.args'), 'utf8')
        .split('\n')
        .filter((l) => l.startsWith('compose up'));
      expect(ups).toHaveLength(2);
      for (const l of ups) expect(l).toContain('--no-deps');
    });

    it('says so when the old one does not answer either', () => {
      const r = release({ ...silent, OLD_AGAIN: '' });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/SITE IS DOWN\. The old server does not answer/);
      expect(r.out).not.toMatch(/IS BACK/);
    });

    it('is not waited for to the end when it keeps falling over', () => {
      const r = release({ ...silent, FELL: '3', HEALTH_SECONDS: '500' });
      expect(r.out).toMatch(/fallen over 3 times/);
      const asked = readFileSync(join(dir, 'log.asked'), 'utf8');
      expect(asked.trim().split('\\n').length).toBeLessThan(6);
    });
  });

  it.each([
    ['the build fails', { BUILD_RC: '1' }, [KEPT, 'build', 'old-image']],
    [
      'the database cannot be copied',
      { COPY_RC: '1' },
      [...BEGUN, 'old-image'],
    ],
  ])('ends before anything has changed when %s', (_, over, did) => {
    const r = release(over);
    expect(r.code).toBe(1);
    expect(r.did.filter(Boolean)).toEqual(did);
  });

  describe.each([
    ['cannot be kept', { KEEP_RC: '1' }],
    ['has no name', { NAME: 'sha256:abc' }],
  ])('the old image %s', (_, over) => {
    it('a server that answers is not given up for that', () => {
      const r = release(over);
      expect(r.code).toBe(1);
      expect(r.did).not.toContain('build');
      expect(r.out).toMatch(/Nothing was changed/);
    });

    it('a silent one is: the release may be the repair', () => {
      const good = release({ ...over, OLD: '' });
      expect(good.code).toBe(0);
      expect(good.out).toMatch(/WARNING: its image cannot be kept/);
      rmSync(join(dir, 'log'));
      const bad = release({ ...over, OLD: '', ANSWERS: '' });
      expect(bad.out).toMatch(/SITE IS DOWN\. There is no old server/);
    });
  });

  describe('no way back outlives the release that closed it', () => {
    const marked = { SHOWN: '[X] 1 Old0\\n[ ] Drops2\\n' };
    const again = (over: Record<string, string>) => {
      rmSync(join(dir, 'log'));
      return release(over);
    };

    it('a second release that fails does not start the old code either', () => {
      expect(release({ ...marked, ANSWERS: '' }).code).toBe(1);
      const r = again({ ANSWERS: '', OLD: '' });
      expect(r.did).not.toContain('old-image');
      expect(r.out).toMatch(/No way back/);
      expect(r.out).toMatch(/SITE IS DOWN\. The old server is not brought/);
      // Nor does one that ends early give the old code its name back.
      expect(again({ COPY_RC: '1', OLD: '' }).did).not.toContain('old-image');
      // A new server that answers opens it again.
      expect(again({ OLD: '' }).code).toBe(0);
      expect(again({ ANSWERS: '' }).did).toContain('old-image');
    });

    // The third review: closed for ever by a server that was only slow.
    it('opens by itself when that new server came up after all', () => {
      expect(release({ ...marked, ANSWERS: '' }).code).toBe(1);
      const r = again({ OLD: COMMIT, OLD_AGAIN: COMMIT, ANSWERS: '' });
      expect(r.did).toContain('old-image');
      expect(r.out).toMatch(/THE OLD SERVER IS BACK/);
    });

    it('not when the old one was started by hand', () => {
      release({ ...marked, ANSWERS: '' });
      expect(again({ ANSWERS: '' }).did).not.toContain('old-image');
    });

    it('opens when the migration turns out to be still pending', () => {
      release({ ...marked, RUN_RC: '1', AFTER: 'nothing\\n' });
      const r = again({ ...marked, OLD: '', RUN_RC: '1' });
      expect(r.did.slice(-2)).toEqual(['old-image', 'start']);
    });

    it('a rollback that is certain leaves it open', () => {
      release({ ...marked, RUN_RC: '1' });
      expect(again({ ANSWERS: '' }).did).toContain('old-image');
    });

    it.each([
      ['the database does not say', { AFTER: 'nothing\\n' }],
      [
        'the migration is still at work',
        { STILL_THERE: 'x', HEALTH_PAUSE: '0' },
      ],
    ])('is closed when %s: the old server is not started', (_, over) => {
      const r = release({ ...marked, RUN_RC: '1', ...over });
      expect(r.code).toBe(1);
      expect(r.did).not.toContain('start');
      expect(r.did).not.toContain('old-image');
      expect(r.out).toMatch(/NOT CERTAIN[\s\S]*SITE IS DOWN/);
      expect(r.out).not.toMatch(/rolled back/);
    });
  });

  it('the reader is gone during the build, without a signal: nothing is changed', async () => {
    const log = join(dir, 'log');
    const child = spawn('bash', [SCRIPT, COMMIT], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env({ SLOW_BUILD: '2' }),
    });
    const done = () =>
      existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    const until = async (what: () => boolean) => {
      for (let i = 0; i < 150 && !what(); i++)
        await new Promise((r) => setTimeout(r, 100));
    };
    await until(() => done().includes('build'));
    child.stdout.destroy();
    child.stderr.destroy();
    await until(() => done().includes('old-image'));
    expect(done()).toEqual([KEPT, 'build', 'old-image']);
    // What nobody saw is on the server.
    const last = join(dir, 'release-last.log');
    await until(() => existsSync(last));
    expect(readFileSync(last, 'utf8')).toMatch(/connection was cut/);
  }, 20_000);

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
      did: [...BEGUN, 'show', 'stop', 'migrate', 'show', 'up'],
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
    ['goes through', '0', [...BEGUN, 'show', 'stop', 'migrate', 'up']],
    [
      'fails',
      '1',
      [...BEGUN, 'show', 'stop', 'migrate', 'show', 'old-image', 'start'],
    ],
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
      // It goes on to its own end, and leaves its words for whoever lost the
      // connection — the last thing it writes. Waited for: the folder was
      // removed under a script still at work (nightly, 29 December 2026).
      const last = join(dir, 'release-last.log');
      await until(
        () =>
          existsSync(last) && /Answers after/.test(readFileSync(last, 'utf8')),
      );
      expect(readFileSync(last, 'utf8')).toMatch(/Answers after/);
    },
    20_000,
  );
});
