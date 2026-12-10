import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Every deletion the API offers is written down here (3 December 2026,
 * undo R-11): either it has its restore beside it in the same controller —
 * `DELETE x` with `POST x/restore` — or it is undone another way, or it has
 * none, each with the reason. A new deletion with neither fails; so does a
 * line whose deletion is gone or which has since got its own restore.
 */
const ROOT = join(__dirname, '..');

/** Undone, but not by a `x/restore` beside it. */
const UNDONE_OTHERWISE: Record<string, string> = {
  'cart DELETE assignments/:id': 'put on the day again by the same rules',
  'cart DELETE cancellations/:id': 'itself takes back a cancellation',
  'cleaning DELETE': 'the same group assigned again',
  'duties DELETE :id/place': 'POST duties/:id/restore brings the rows back',
  'local-needs DELETE :id/used': 'itself takes back «used»',
  'me DELETE tasks/:id/done': 'itself takes back «Сделано» (R-12)',
  'meeting-moves DELETE :week/:kind': 'itself takes a move back',
  'service-groups DELETE :id/publishers/:publisherId':
    'POST service-groups/:id/restore brings the group back',
  'service-log DELETE entries/:id': 'the entry is written again',
  'publishers DELETE :id/status-override':
    'back to the status the reports give; set again in one step',
  'publishers DELETE :id/pioneer-no-quota': 'the period is written again',
  'users DELETE without-login/:publisherId/not-needed':
    '«Вход не нужен» marked again in one step (R-25)',
  'service-reports DELETE before-member/:publisherId/ok':
    '«Всё верно» said again in one step (R-41)',
};

/** No undo, and why. */
const NO_UNDO: Record<string, string> = {
  'me/calendar-feed DELETE': 'a calendar link; connected again in one step',
  'push-tokens DELETE': 'a device token, on sign-out',
  'web-push-subscriptions DELETE': 'a browser subscription',
  'territories DELETE assignments/:id/share-link': 'a share link, made anew',
  'territories DELETE requests/mine': 'one’s own request, withdrawn',
  'cart DELETE assignments/:id/mine': 'one’s own place, given up',
  'cart DELETE requests/:id': 'one’s own request, withdrawn',
  'territory-recut DELETE proposals/:id/remark': 'one’s own remark',
  // Sign-in on another device (3 December 2026).
  'auth DELETE sessions/:id':
    'a sign-in ended from another device; signing in again is the way back',
  'auth DELETE sign-in-codes/:id': 'a code called off; a new one is one tap',
  'aux-applications DELETE :id': 'one’s own application (undo stage 3)',
  'songs DELETE :id': 'a song deactivated, not erased',
  'public-talks DELETE :id': 'a talk retired, not erased',
  'pioneer-school DELETE :id': 'no screen deletes a school',
  'tasks DELETE meetings/:id': 'the agenda left the app on 1 December 2026',
  'responsibilities DELETE :type/:userId': 'undo stage 3: given again',
  'meeting-attendance DELETE': 'undo stage 3: the count is typed again',
};

function controllers(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) controllers(p, out);
    else if (n.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

const PATH = /\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/;

function routes() {
  const deletes: { key: string; hasRestore: boolean; file: string }[] = [];
  for (const file of controllers(ROOT)) {
    const src = readFileSync(file, 'utf8');
    const base = /@Controller\(\s*['"`]([^'"`]*)['"`]/.exec(src)?.[1] ?? '';
    const of = (verb: string) =>
      [...src.matchAll(new RegExp(`@${verb}${PATH.source}`, 'g'))].map(
        (m) => m[1] ?? '',
      );
    const posts = new Set(of('Post'));
    for (const d of of('Delete')) {
      deletes.push({
        key: `${base} DELETE${d ? ` ${d}` : ''}`,
        hasRestore: posts.has(d ? `${d}/restore` : 'restore'),
        file: relative(ROOT, file),
      });
    }
  }
  return deletes;
}

describe('every deletion has its undo, or a written reason (undo R-11)', () => {
  const all = routes();

  it('a deletion without a restore beside it is in the ledger', () => {
    const missing = all
      .filter((r) => !r.hasRestore)
      .filter((r) => !(r.key in UNDONE_OTHERWISE) && !(r.key in NO_UNDO))
      .map((r) => `${r.key} (${r.file})`);
    expect(missing).toEqual([]);
  });

  it('the ledger names only deletions that exist and have no restore of their own', () => {
    const byKey = new Map(all.map((r) => [r.key, r]));
    const stale = [...Object.keys(UNDONE_OTHERWISE), ...Object.keys(NO_UNDO)]
      .filter((k) => !byKey.has(k) || byKey.get(k)!.hasRestore)
      .sort();
    expect(stale).toEqual([]);
  });

  it('the scan sees the deletions (the parser still works)', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.find((r) => r.key === 'tasks DELETE :id')?.hasRestore).toBe(
      true,
    );
  });
});
