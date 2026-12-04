import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every route that changes something says who may call it (24 September).
 *
 * RolesGuard lets a route without @Roles through to anyone signed in — that
 * is how «revoke an invitation» ended up open to every member while its own
 * comment said «admin only». This test reads each controller and fails on a
 * POST, PATCH, PUT or DELETE that carries no @Roles, @RequireResponsibility
 * or @UseGuards of its own — unless its controller is listed below, where
 * the service itself checks the caller (and the reason is written down).
 */
const CHECKED_IN_SERVICE: Record<string, string> = {
  absences: 'service: a person for himself, planners for others',
  announcements:
    'service: the coordinator of the body of elders, his assistant, admins write; the chairman of that meeting ticks his list',
  'announcements/suggestions':
    'service: the same writers as announcements (AnnouncementsService.assertWriter)',
  'announcements/templates':
    'service: the writers of announcements (AnnouncementsService.assertWriter)',
  'announcements/screens':
    'service: the writers of announcements and the overseer of the Life and Ministry meeting',
  'aux-applications':
    'service: the applicant his own, the committee\u2019s places, an elder in an open one, the secretary for a paper',
  auth: 'sign-in, reset and one\u2019s own account — public or self by design',
  'auxiliary-pioneers': 'service: self-application, managers for others',
  'co-visit-folder':
    'service: the coordinator of the body of elders, the secretary, the service overseer',
  'conduct-live': 'service: chairman, timekeeper or admin of that week',
  'conduct-runs': 'service: chairman, timekeeper or admin of that week',
  cart: 'the self-service routes (a wish, its withdrawal, «не смогу»); the rest carry @UseGuards(ResponsibilityGuard)',
  'client-errors':
    'a failure report, open by design: the sign-in screen can fail too; throttled, bounded and scrubbed, it changes nothing but the journal',
  cleaning: 'the group plans its own day; the service checks the group',
  'external-congregations': 'service: talk coordinators',
  journal: 'service: assertMayAsk (admin)',
  'local-needs': 'service: life-and-ministry overseer',
  me: 'the caller\u2019s own data',
  'me/calendar-feed': 'the caller\u2019s own calendar link',
  'not-held':
    'service: rightsOf — midweek overseer, weekend coordinator, duties coordinator, admin',
  'meeting-moves':
    'service: life-and-ministry overseer (midweek), body coordinator (weekend), admin; after the fact admin or body coordinator',
  'pioneer-meetings':
    'service: admin, coordinator of the body of elders, service overseer',
  'pioneer-school': 'service: admin',
  'print-docs':
    'any signed-in person hands over a sheet the app already showed him, for Safari to print; it reads nothing',
  'push-tokens': 'the caller\u2019s own device',
  'service-log': 'the caller\u2019s own hours log, nobody else\u2019s',
  'service-reports': 'service: own report, group overseer, secretary',
  'talk-exchange': 'service: talk coordinators',
  tasks: 'service: elders, addressees',
  territories:
    'service: TerritoryAccessService — keepers import and confirm; the committee only sees, once confirmed',
  'territory-recut':
    'service: TerritoryAccessService — keepers draw the draft; the committee remarks and records its decision',
  'visiting-speakers': 'service: talk coordinators',
  // The repertoire of our own speakers (1 December 2026): the same people
  // as the guest directory, checked in OurRepertoireService.assertKeeps.
  'our-speakers': 'service: talk coordinators',
  'web-push-subscriptions': 'the caller\u2019s own browser',
};

function controllers(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...controllers(p));
    else if (name.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

describe('every route that changes something says who may call it', () => {
  const root = join(__dirname, '..');
  const bare: string[] = [];
  for (const file of controllers(root)) {
    const src = readFileSync(file, 'utf8');
    const base = /@Controller\('([^']*)'\)/.exec(src)?.[1] ?? file;
    if (base in CHECKED_IN_SERVICE) continue;
    const head = src.slice(0, src.indexOf('export class'));
    const classGuarded = /@(Roles|RequireResponsibility)\(/.test(head);
    const body = src.slice(src.indexOf('export class'));
    // A handler: a run of decorators, then its name and «(».
    const re =
      /((?:\s*@[A-Za-z]+\((?:[^()]|\([^()]*\))*\)\s*)+)\s*(?:async\s+)?([a-zA-Z]+)\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const decos = m[1];
      const verb = /@(Post|Patch|Put|Delete)\(/.exec(decos);
      if (!verb) continue;
      const own = /@(Roles|RequireResponsibility|UseGuards)\(/.test(decos);
      if (!own && !classGuarded) bare.push(`${base} ${verb[1]} ${m[2]}`);
    }
  }

  it('finds no route that changes something with nobody named to call it', () => {
    expect(bare).toEqual([]);
  });
});
