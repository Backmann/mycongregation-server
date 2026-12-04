import { readFileSync } from 'fs';
import { join } from 'path';
import { JOURNAL_RESTORABLE } from '../audit-log/journal-restorable';

/**
 * The journal list dry-runs each restorable deletion's restore on every
 * load (3 December 2026): a restore that writes anything before
 * stopIfDryRun writes on a page load. The review found one — a past visit's
 * refusal journalled «DENY» each time the page opened. Each restore is read
 * here: it must stop, and nothing above the stop may write directly. A
 * helper that writes is caught by the DB spec journal-restore (counts).
 */
const RESTORES: Record<string, [file: string, method: string]> = {
  elder_task: ['tasks/tasks.service.ts', 'restoreTask'],
  meeting_announcement: ['announcements/announcements.service.ts', 'restore'],
  special_event: ['special-events/special-events.service.ts', 'restore'],
  service_report: [
    'service-reports/service-reports.service.ts',
    'restoreReport',
  ],
  talk_exchange: ['talk-exchange/talk-exchange.service.ts', 'restore'],
  visiting_speaker: [
    'visiting-speakers/visiting-speakers.service.ts',
    'restore',
  ],
  external_congregation: [
    'external-congregations/external-congregations.service.ts',
    'restore',
  ],
  service_group: ['service-groups/service-groups.service.ts', 'restore'],
  absence: ['absences/absences.service.ts', 'restore'],
  co_visit_item: ['co-visit-items/co-visit-items.service.ts', 'restore'],
  pioneer_meeting: ['pioneer-meetings/pioneer-meetings.service.ts', 'restore'],
};

/** The body of `async <method>(` — by braces, from the signature on. */
function body(source: string, method: string): string {
  const start = source.search(new RegExp(`\\n  async ${method}\\(`));
  if (start < 0) return '';
  const sig = /\)(?::[^\n]*)? \{\n/g;
  sig.lastIndex = start;
  const found = sig.exec(source);
  if (!found) return '';
  const open = found.index + found[0].length - 2;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1);
  }
  return '';
}

const WRITES =
  /\.(save|insert|update|delete|softDelete|softRemove|remove|restore|increment)\(|unDelete\(|logEvent\(|logFact\(|logCreate\(|logUpdate\(|\.journal\(|announce\(|notify|\.push\(|\.add\(/;

describe('restores the journal dry-runs', () => {
  it('lists every kind the journal brings back', () => {
    expect(Object.keys(RESTORES).sort()).toEqual(
      Object.keys(JOURNAL_RESTORABLE).sort(),
    );
  });

  it.each(Object.entries(RESTORES))(
    '%s stops before its first write',
    (_kind, [file, method]) => {
      const source = readFileSync(join(__dirname, '..', file), 'utf8');
      const text = body(source, method);
      expect(text).not.toBe('');
      const stop = text.indexOf('stopIfDryRun(opts)');
      expect(stop).toBeGreaterThan(0);
      const before = text
        .slice(0, stop)
        .split('\n')
        .filter((l) => !l.trim().startsWith('//'))
        .join('\n');
      expect(before.match(WRITES)?.[0] ?? null).toBeNull();
    },
  );
});
