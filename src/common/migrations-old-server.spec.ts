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
 * What needs one of the two is found here by its SQL.
 */
const DIR = join(__dirname, '..', 'migrations');
/** Applied before the rule. */
const BEFORE = 1965000000000;

/** The SQL of up(), without comments. */
function upOf(source: string): string {
  const from = source.search(/async up\s*\(/);
  const to = source.search(/async down\s*\(/);
  return source
    .slice(from, to > from ? to : undefined)
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
}

/** What the old server may stumble over, in words. */
export function risks(source: string): string[] {
  const up = upOf(source);
  const made = new Set(
    [...up.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?(\w+)"?/gi)].map(
      (m) => m[1],
    ),
  );
  const out: string[] = [];
  const has = (re: RegExp, what: string) => {
    if (re.test(up)) out.push(what);
  };
  has(/\bDROP\s+(COLUMN|TABLE|TYPE|VIEW|FUNCTION)\b/i, 'takes something away');
  has(/\bRENAME\b/i, 'renames');
  has(/\bSET\s+NOT\s+NULL\b/i, 'refuses empty values');
  has(/\bALTER\s+COLUMN\b[^;`]*\bTYPE\b/i, 'changes a type');
  for (const m of up.matchAll(
    /\bADD\s+COLUMN\b([^;`]*?)(?=,\s*ADD\b|[;`])/gi,
  )) {
    if (/\bNOT\s+NULL\b/i.test(m[1]) && !/\bDEFAULT\b/i.test(m[1])) {
      out.push('adds a column the old server does not fill');
    }
  }
  // The old server writes on while the rows are moved or the rule is new.
  for (const m of up.matchAll(
    /\bALTER\s+TABLE\s+(?:IF EXISTS\s+)?(?:ONLY\s+)?"?(\w+)"?[^;`]*\bADD\s+CONSTRAINT\b/gi,
  )) {
    if (!made.has(m[1])) out.push(`puts a rule on ${m[1]}`);
  }
  for (const m of up.matchAll(
    /\bCREATE\s+UNIQUE\s+INDEX\b[^;`]*?\bON\s+"?(\w+)"?/gi,
  )) {
    if (!made.has(m[1])) out.push(`puts a rule on ${m[1]}`);
  }
  for (const m of up.matchAll(
    /\b(?:UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?"?(\w+)"?\s/gi,
  )) {
    if (!/^(SET|CASCADE|ON)$/i.test(m[1]) && !made.has(m[1])) {
      out.push(`rewrites rows of ${m[1]}`);
    }
  }
  return [...new Set(out)];
}

const MARK = /@(?:stops-old-server|old-server-safe):\s*\S.{9,}/;

describe('a migration the old server cannot live with says so', () => {
  const files = readdirSync(DIR)
    .filter((f) => /^\d+-.*\.ts$/.test(f) && !f.endsWith('.spec.ts'))
    .map((f) => ({ f, source: readFileSync(join(DIR, f), 'utf8') }));

  it('every new one is harmless, or marked with a reason', () => {
    const unmarked = files
      .filter(({ f }) => Number(f.split('-')[0]) > BEFORE)
      .map(({ f, source }) => ({ f, source, r: risks(source) }))
      .filter(({ source, r }) => r.length && !MARK.test(source))
      .map(({ f, r }) => `${f}: ${r.join('; ')}`);
    expect(unmarked).toEqual([]);
  });

  it('names itself, so the deploy finds its file', () => {
    for (const { f, source } of files) {
      if (Number(f.split('-')[0]) <= BEFORE) continue;
      const cls = /export class (\w+) /.exec(source)?.[1] ?? '';
      expect([f, cls.endsWith(f.split('-')[0])]).toEqual([f, true]);
    }
  });

  const up = (sql: string) =>
    risks(`async up(q) { await q.query(\`${sql}\`); } async down(q) {
      await q.query(\`DROP TABLE "x"\`); }`);

  it.each([
    'ALTER TABLE "a" ADD COLUMN IF NOT EXISTS "b" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE "a" ADD COLUMN "b" text NULL, ADD COLUMN "c" int NOT NULL DEFAULT 0',
    'CREATE TABLE "a" ("id" uuid NOT NULL, "b" uuid REFERENCES "p"("id") ON DELETE SET NULL ON UPDATE CASCADE)',
    'CREATE INDEX "i" ON "a" ("b")',
  ])('harmless: %s', (sql) => expect(up(sql)).toEqual([]));

  it.each([
    ['ALTER TABLE "a" DROP COLUMN "b"', /takes/],
    ['DROP TABLE IF EXISTS "a"', /takes/],
    ['ALTER TABLE "a" RENAME COLUMN "b" TO "c"', /renames/],
    ['ALTER TABLE "a" ALTER COLUMN "b" SET NOT NULL', /empty/],
    ['ALTER TABLE "a" ALTER COLUMN "b" TYPE text', /type/],
    ['ALTER TABLE "a" ADD COLUMN "b" int NOT NULL', /does not fill/],
    [
      'ALTER TABLE "a" ADD COLUMN "b" int NOT NULL, ADD COLUMN "c" int DEFAULT 1',
      /does not fill/,
    ],
    ['ALTER TABLE "a" ADD CONSTRAINT "x" CHECK ("b" > 0)', /rule on a/],
    ['CREATE UNIQUE INDEX IF NOT EXISTS "i" ON "a" ("b")', /rule on a/],
    ['UPDATE "a" SET "b" = 1', /rewrites rows of a/],
    ['DELETE FROM a WHERE b', /rewrites rows of a/],
  ])('says so: %s', (sql, what) => expect(up(sql).join()).toMatch(what));

  it('finds the two that really did break the old server', () => {
    const of = (n: string) =>
      risks(files.find(({ f }) => f.includes(n))!.source).join();
    expect(of('AgendaLeavesTheApp')).toMatch(/takes/);
    expect(of('DropPairAgreements')).toMatch(/takes/);
  });
});
