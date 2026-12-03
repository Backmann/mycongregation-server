import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Auxiliary pioneer periods and field service meetings are kept when deleted
 * (30 November 2026), for «Отменить». The repositories leave a deleted row
 * out by themselves; a hand-written SQL statement does not. Before that day
 * a statement over these tables could not see a deleted row, because there
 * was none — so one written then, or later from habit, would quietly count
 * a deleted period as served or a deleted meeting as held (the visit
 * folder's stamp and the card merge's overlap did, until this change).
 *
 * Every string in the code that names one of these tables must therefore
 * say something about `deleted_at`. The migrations, the anonymous copy's
 * column list and the tests are not readers.
 */
const TABLES = [
  'auxiliary_pioneers',
  'field_service_meetings',
  // Undo stage 1 (2 December 2026).
  'elder_tasks',
  'pioneer_spells',
  'territory_no_calls',
  'pioneer_meetings',
  'external_congregations',
  'territory_assignments',
  // Undo stage 2 (3 December 2026).
  'meeting_announcements',
  'halls',
  'circuit_overseers',
  'cart_locations',
  'meeting_settings',
  'conduct_runs',
  'conduct_live',
  // Undo stage 3 (3 December 2026).
  'territory_businesses',
  'territory_splits',
  'territory_recut_proposals',
];
const SRC = join(__dirname, '..');
const NOT_READERS = [/^migrations\//, /\.spec\.ts$/, /^anon-copy\/plan\.ts$/];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

/** The string literals of a source: '…', "…" and `…` (one level). */
function literals(source: string): string[] {
  const out: string[] = [];
  const re = /`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
  for (const m of source.matchAll(re)) out.push(m[0]);
  return out;
}

export function unguarded(source: string): string[] {
  return literals(source).filter(
    (s) =>
      TABLES.some((t) => new RegExp(`\\b${t}\\b`).test(s)) &&
      // The bare name alone is a label (an entity, a kind), not a statement.
      !TABLES.includes(s.slice(1, -1)) &&
      // A module path (`../halls/halls.module`) is no statement either.
      !/^.\.{1,2}\//.test(s) &&
      !/deleted_at/.test(s),
  );
}

describe('raw SQL over tables kept when deleted', () => {
  it('every statement naming one says what it does with deleted rows', () => {
    const offenders: string[] = [];
    for (const path of files(SRC)) {
      const rel = relative(SRC, path).split('\\').join('/');
      if (NOT_READERS.some((r) => r.test(rel))) continue;
      for (const s of unguarded(readFileSync(path, 'utf8'))) {
        offenders.push(`${rel}: ${s.slice(0, 120)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('catches a statement that forgets them (the guard itself)', () => {
    expect(
      unguarded(
        'q(`SELECT id FROM auxiliary_pioneers t WHERE t.publisher_id = $1`)',
      ),
    ).toHaveLength(1);
    expect(
      unguarded(
        'q(`SELECT id FROM auxiliary_pioneers t WHERE t.deleted_at IS NULL`)',
      ),
    ).toHaveLength(0);
    // A piece of a statement, its FROM elsewhere (the visit folder's stamp).
    expect(
      unguarded('rowsStamp(`auxiliary_pioneers t WHERE t.publisher_id = $1`)'),
    ).toHaveLength(1);
    expect(unguarded("@Entity('auxiliary_pioneers')")).toHaveLength(0);
  });
});
