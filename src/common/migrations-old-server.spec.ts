import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Since 26 December 2026 the deploy migrates the database while the OLD
 * server is still serving (scripts/release-container.sh). So a migration must
 * be one the old code can live with for a few seconds — or say that it is
 * not, and the deploy stops the old server for it:
 *
 *   @stops-old-server: why     the old server is stopped before it runs
 *   @old-server-safe: why      looked at; the old code does not mind
 *
 * Harmless without a word is a short list: a new table, whatever is done to
 * it, a new column that may stay empty, a plain index. Everything else needs
 * one of the two. The SQL is what up() really sends, loops and all: it is run
 * here against a runner that only writes down.
 */
const DIR = join(__dirname, '..', 'migrations');
/** Those before the rule: all of them were applied. */
const BEFORE = 1965000000000;
const HOW_MANY_BEFORE = 241;

interface Up {
  up(runner: unknown): Promise<void>;
}

/** What up() sends, and whether it did more than send SQL. */
async function sent(migration: Up): Promise<string[]> {
  const out: string[] = [];
  const runner = new Proxy(
    {},
    {
      get: (_, name) => (sql?: unknown) => {
        out.push(
          name === 'query' ? String(sql) : `RUNNER ${String(name)} (not SQL)`,
        );
        return Promise.resolve([]);
      },
    },
  );
  try {
    await migration.up(runner);
  } catch {
    out.push('RUNNER needs an answer from the database');
  }
  return out;
}

const NAME = String.raw`(?:"?\w+"?\.)?"?(\w+)"?`;

/** The top-level commas only: numeric(6,2) is one thing. */
function parts(s: string): string[] {
  const out = [''];
  let depth = 0;
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((p) => p.trim());
}

/** What the old server may stumble over; nothing where it cannot. */
export function risks(sqls: string[]): string[] {
  const made = new Set<string>();
  const out = new Set<string>();
  for (const sql of sqls) {
    if (/\$\w*\$/.test(sql)) {
      out.add('runs a block');
      continue;
    }
    const bare = sql
      .replace(/'(?:[^']|'')*'/g, "''")
      .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
    for (const raw of bare.split(';')) {
      const s = raw.replace(/\s+/g, ' ').trim();
      if (!s) continue;
      let m: RegExpExecArray | null;
      const re = (x: string) => new RegExp(x, 'i').exec(s);
      if ((m = re(`^CREATE TABLE (?:IF NOT EXISTS )?${NAME}`))) made.add(m[1]);
      else if (
        re('^(COMMENT ON|CREATE (TYPE|SEQUENCE)|ALTER TYPE .* ADD VALUE)')
      )
        continue;
      else if (
        (m = re(
          `^CREATE (UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?\\S+ ON (?:ONLY )?${NAME}`,
        ))
      ) {
        if (m[1] && !made.has(m[2])) out.add(`puts a rule on ${m[2]}`);
      } else if (
        (m = re(`^(?:INSERT INTO|UPDATE|DELETE FROM) (?:ONLY )?${NAME}`))
      ) {
        if (!made.has(m[1])) out.add(`rewrites rows of ${m[1]}`);
      } else if (
        (m = re(`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?${NAME} (.*)$`))
      ) {
        if (made.has(m[1])) continue;
        for (const p of parts(m[2])) {
          const plain = p.replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '');
          const column =
            /^ADD (?:COLUMN )?/i.test(p) &&
            !/^ADD (CONSTRAINT|UNIQUE|CHECK|PRIMARY|FOREIGN|EXCLUDE)\b/i.test(
              p,
            );
          if (!column) out.add(`changes ${m[1]}: ${p.slice(0, 40)}`);
          else if (/\bNOT NULL\b/i.test(plain) && !/\bDEFAULT\b/i.test(plain))
            out.add(`adds to ${m[1]} what the old server does not fill`);
        }
      } else out.add(s.slice(0, 50));
    }
  }
  return [...out];
}

const MARK =
  /^\s*(?:\/\*\*|\*|\/\/)\s*@(?:stops-old-server|old-server-safe): \S.{9,}/m;
const numberOf = (f: string) => Number(f.split('-')[0]);

describe('a migration the old server cannot live with says so', () => {
  const files = readdirSync(DIR).filter(
    (f) => /^\d+-.*\.ts$/.test(f) && !f.endsWith('.spec.ts'),
  );
  const load = (f: string) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const all = require(join(DIR, f)) as Record<string, new () => Up>;
    const [name] = Object.keys(all);
    return { name, migration: new all[name]() };
  };

  it('every new one is harmless, or marked with a reason', async () => {
    const unmarked: string[] = [];
    for (const f of files.filter((x) => numberOf(x) > BEFORE)) {
      const r = risks(await sent(load(f).migration));
      if (r.length && !MARK.test(readFileSync(join(DIR, f), 'utf8'))) {
        unmarked.push(`${f}: ${r.join('; ')}`);
      }
    }
    expect(unmarked).toEqual([]);
  });

  it('none is slipped in under an older number', () => {
    expect(files.filter((f) => numberOf(f) <= BEFORE)).toHaveLength(
      HOW_MANY_BEFORE,
    );
  });

  it('names itself on one line, so the deploy finds its file', () => {
    for (const f of files.filter((x) => numberOf(x) > BEFORE)) {
      const { name } = load(f);
      expect([f, name.endsWith(String(numberOf(f)))]).toEqual([f, true]);
      expect(readFileSync(join(DIR, f), 'utf8')).toMatch(
        new RegExp(`class ${name}( |$)`, 'm'),
      );
    }
  });

  it.each([
    'ALTER TABLE "a" ADD COLUMN IF NOT EXISTS "b" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE "a" ADD COLUMN "b" text NULL, ADD "c" numeric(6,2) NOT NULL DEFAULT 0',
    'CREATE TABLE "a" ("id" uuid NOT NULL REFERENCES "p"("id") ON DELETE SET NULL ON UPDATE NO ACTION)',
    'CREATE TABLE "a" ("b" int); CREATE UNIQUE INDEX "i" ON "a" ("b"); INSERT INTO a VALUES (1)',
    'CREATE INDEX "i" ON "a" ("b") -- RENAME is not meant',
    `COMMENT ON COLUMN a.b IS 'DROP; TABLE'`,
  ])('harmless: %s', (sql) => expect(risks([sql])).toEqual([]));

  it.each([
    'ALTER TABLE "a" DROP COLUMN "b"',
    'ALTER TABLE "a" DROP "b"',
    'DROP TABLE IF EXISTS "a"',
    'DROP INDEX "i"',
    'TRUNCATE a',
    'REVOKE ALL ON a FROM b',
    'CREATE TRIGGER t BEFORE INSERT ON a EXECUTE FUNCTION f()',
    'ALTER TABLE "a" RENAME COLUMN "b" TO "c"',
    'ALTER TABLE "a" ALTER COLUMN "b" SET NOT NULL',
    'ALTER TABLE "a" ALTER COLUMN "b" DROP DEFAULT',
    'ALTER TABLE "a" ALTER COLUMN "b" TYPE text',
    'ALTER TABLE "a" ADD "b" int NOT NULL',
    `ALTER TABLE "a" ADD "b" text NOT NULL CHECK ("b" <> 'default')`,
    'ALTER TABLE "a" ADD COLUMN "b" int, ADD COLUMN "c" int NOT NULL',
    'ALTER TABLE "a" ADD CONSTRAINT "x" CHECK ("b" > 0)',
    'ALTER TABLE "a" ADD UNIQUE ("b")',
    'CREATE UNIQUE INDEX IF NOT EXISTS "i" ON "a" ("b")',
    'UPDATE "public"."a" SET "b" = 1',
    'DELETE FROM "a"',
    'DO $$ BEGIN DROP TABLE a; END $$',
    'SELECT 1',
  ])('needs a word: %s', (sql) => expect(risks([sql])).not.toEqual([]));

  it('sees what is sent from a loop, a helper or the runner itself', async () => {
    const seen = async (up: Up['up']) => risks(await sent({ up }));
    expect(
      await seen(async (q) => {
        for (const t of ['x', 'y'])
          await (q as { query(s: string): Promise<void> }).query(
            `UPDATE "${t}" SET a = 1`,
          );
      }),
    ).toEqual(['rewrites rows of x', 'rewrites rows of y']);
    expect(
      await seen((q) =>
        (q as { dropColumn(t: string): Promise<void> }).dropColumn('a'),
      ),
    ).not.toEqual([]);
  });

  it.each(['AgendaLeavesTheApp', 'DropPairAgreements', 'CardLinksAreKeys'])(
    'finds a real one: %s',
    async (n) => {
      const f = files.find((x) => x.includes(n))!;
      expect(risks(await sent(load(f).migration))).not.toEqual([]);
    },
  );
});
