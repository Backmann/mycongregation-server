import * as path from 'node:path';
import { type Fn, readCallGraph, reached } from '../../test/call-graph';

/**
 * NOTHING CHANGES IN SILENCE (R-05, 28 December 2026).
 *
 * The journal answers «who changed this», and until that day it could not
 * for forty routes: ten people moved to another group at once, the address a
 * new password is sent to, a removed part brought back, the prayer that
 * follows the chairman. Nobody had decided so — each was simply forgotten.
 *
 * So every route and every nightly job that writes to the database must reach
 * the journal, or stand below with the reason why it does not. A new one that
 * does neither fails here, and so does a reason that is no longer needed.
 *
 * What this cannot see: a route that writes its line on one path only. For
 * the rows people ask about most the second test looks at each function by
 * itself; the rest is held by test/db/journal-gaps.db-spec.ts.
 */
jest.setTimeout(180_000);

/** Delivery of messages: what was sent and seen, no change of any data. */
const DELIVERY = new Set([
  'NotificationOutbox',
  'PushReceipt',
  'PushToken',
  'WebPushSubscription',
  'AssignmentNotice',
  'ProgrammeNotice',
  'CoVisitTold',
  'ReminderLog',
  'InboxSeen',
  'AgendaSeen',
  'NotificationPreference',
]);

const OWN = "the person's own setting or device, nobody else's data";
const COMING_IN = 'coming in and going out; «last seen» says it on the account';
const WALK =
  'marks of a walk, kept with their time and gone with the territory';
const FOLDER =
  "the visit's folder says itself who ticked what and when; the answers are the elders' own and an administrator may not be one";
const CONDUCT =
  "minutes and counsel of a meeting: the elders' own, kept for a short time and by themselves";
const TIDY = 'cleans up after its time; a line would keep what is to be gone';
const OWN_TASKS =
  "the app's own reminders among the elders' tasks; the task says what for";

/** route → why the journal has no line of it. */
const SILENT: Record<string, string> = {
  'CRON ServerErrors.prune': TIDY,
  'POST auth/bootstrap': 'the very first account: there is no journal yet',
  'POST auth/login': COMING_IN,
  'POST auth/refresh': COMING_IN,
  'POST auth/logout': COMING_IN,
  'POST auth/code/redeem': COMING_IN,
  'POST auth/forgot-password':
    'asked by whoever knows an address, with no sign-in; the new password itself has its line',
  'POST auth/invite/resend':
    'asked by whoever knows an address, with no sign-in; the new password itself has its line',
  'POST auth/sessions/end-others': OWN,
  'DELETE auth/sessions/:id': OWN,
  'POST auth/sign-in-codes': OWN,
  'DELETE auth/sign-in-codes/:id': OWN,
  'PATCH auth/me': OWN,
  'POST card-merge/preview': 'tried in a transaction that is always undone',
  'POST assignments/notify-changes':
    'tells people of changes that each have their line',
  'PUT territories/assignments/:id/paper': WALK,
  'PUT territories/divisions/:id/take': WALK,
  'PUT territories/divisions/:id/move': WALK,
  'PUT territories/divisions/:id/mark': WALK,
  'PUT territories/businesses/:id/mark': WALK,
  'PUT territory-parts/:token/take': WALK,
  'PUT territory-parts/:token/mark': WALK,
  'POST territory-recut/proposals/:id/preview':
    'a draft worked out; what is applied has its line',
  'PUT territory-recut/proposals/:id/remark':
    'a note on a draft, signed there; what is applied has its line',
  'DELETE territory-recut/proposals/:id/remark':
    'a note on a draft, signed there; what is applied has its line',
  'PUT co-visit-folder/:eventId/marks/:key': FOLDER,
  'PUT co-visit-folder/:eventId/s62': FOLDER,
  'PUT co-visit-folder/:eventId/answers/:q': FOLDER,
  'PUT co-visit-folder/:eventId/handed-over': FOLDER,
  'POST co-visit-folder/:eventId/files-deleted': FOLDER,
  'CRON ScheduledJobsService.handleConventionRules':
    'puts up and takes down the ready announcements of a convention by its date; the convention has its line',
  'CRON ScheduledJobsService.handleNotHeldAlert':
    'remembers that an alert was sent',
  'CRON ScheduledJobsService.handleTaskReminders': OWN_TASKS,
  'CRON ScheduledJobsService.handlePioneerMeetingTask': OWN_TASKS,
  'CRON ScheduledJobsService.handleCalendarTasks': OWN_TASKS,
  'CRON ScheduledJobsService.handleCoVisitFolder': FOLDER,
  'CRON ScheduledJobsService.handleLocalNeedsHistory': TIDY,
  'CRON ScheduledJobsService.handleFieldServiceConsistency':
    'makes the empty settings row on first reading',
  'POST field-service-template/preview':
    'makes the empty settings row on first reading',
  'CRON ScheduledJobsService.handleProgrammeNotices':
    'tells people of changes that each have their line',
  'CRON ScheduledJobsService.handleCoVisitNotices':
    'remembers that a notice was sent',
  'CRON ScheduledJobsService.handleSchoolAbsences':
    'absences that follow a school; the invitation has its line',
  'CRON ScheduledJobsService.handleConductRunCleanup': TIDY,
  'PUT conduct-runs': CONDUCT,
  'DELETE conduct-runs': CONDUCT,
  'POST conduct-runs/restore': CONDUCT,
  'PUT conduct-live': CONDUCT,
  'POST conduct-live/take': CONDUCT,
  'POST announcements/:id/read':
    "the chairman's tick while he reads; it holds who and when itself",
  'PATCH me/reminder-ladder': OWN,
  'POST me/push-state': OWN,
  'POST me/calendar-feed': OWN,
  'POST me/calendar-feed/rotate': OWN,
  'PATCH me/calendar-feed': OWN,
  'DELETE me/calendar-feed': OWN,
  'CRON ServiceLogService.prune': TIDY,
  'PUT service-log/entries/:id': "a person's own hours, seen by nobody else",
  'DELETE service-log/entries/:id': "a person's own hours, seen by nobody else",
  'CRON RetentionService.applyNightly': TIDY,
  'POST client-errors': 'a fault of the app itself',
};

/** Who stands where, and who may do what: asked about most. */
const ASKED_ABOUT = [
  'Assignment',
  'Duty',
  'CleaningAssignment',
  'Publisher',
  'User',
  'Responsibility',
  'sql:assignments',
  'sql:duties',
  'sql:cleaning_assignments',
  'sql:publishers',
  'sql:users',
  'sql:responsibilities',
];

/** function → who says it instead, or why it need not be said. */
const SAID_ELSEWHERE: Record<string, string> = {
  'presence/presence.service.ts#PresenceService.touch': COMING_IN,
  'users/users.service.ts#UsersService.touchLastLogin': COMING_IN,
  'users/users.service.ts#UsersService.noteFailedLogin': COMING_IN,
  'users/users.service.ts#UsersService.updateUiLanguage': OWN,
  'notifications/notification-reach.service.ts#NotificationReachService.reportState':
    OWN,
  'notifications/notification-reach.service.ts#NotificationReachService.setLadder':
    OWN,
  'users/users.service.ts#UsersService.setPasswordResetToken':
    'a letter asked for; the new password itself has its line',
  'users/users.service.ts#UsersService.issueCode':
    'said by PublishersService.resendInvite, and the new password itself',
  'users/users.service.ts#UsersService.revokeInvitation':
    'said by PublishersService.revokeInvite',
  'auth/auth.service.ts#AuthService.bootstrap':
    'the very first account: there is no journal yet',
  'publishers/card-merge.service.ts#CardMergeService.execute':
    'said by CardMergeService.merge once it stands',
  'special-events/co-visit-template.service.ts#CoVisitTemplateService.foldStrays':
    'said by logWeek, which compares the whole week',
  'talk-exchange/talk-exchange.service.ts#TalkExchangeService.releaseSlot':
    'only the hidden link to a card; nothing a reader sees',
  'duties/duties.service.ts#DutiesService.putBack':
    'said by the restore that calls it',
  'assignments/assignments.service.ts#AssignmentsService.notifyChanges':
    'the mark «changed since told», not a change',
  'assignments/programme-notice.service.ts#ProgrammeNoticeService.sendNow':
    'the mark «changed since told», not a change',
  'mwb-import/mwb-import.service.ts#MwbImportService.importWeek':
    'said by the import once for all its weeks',
};

const file = (f: Fn) => f.id.split('#')[0];

describe('the journal hears of every change', () => {
  const graph = readCallGraph(path.join(__dirname, '../..'));

  it('reads the server at all', () => {
    // A guard that found nothing would pass for ever.
    expect(graph.entries.length).toBeGreaterThan(400);
    const songs = graph.entries.find((e) => e.route === 'PATCH songs/:id')!;
    const all = [...reached(songs)];
    expect(all.some((f) => f.writes.has('Song'))).toBe(true);
    expect(all.some((f) => f.logs)).toBe(true);
  });

  it('from every route and every nightly job', () => {
    const silent = new Map<string, string>();
    for (const e of graph.entries) {
      const all = [...reached(e)];
      if (all.some((f) => f.logs)) continue;
      const writes = [...new Set(all.flatMap((f) => [...f.writes]))];
      if (writes.every((w) => DELIVERY.has(w))) continue;
      // A job is known by its name: its hour may move.
      const name = e.route.startsWith('CRON')
        ? `CRON ${e.id.split('#')[1]}`
        : e.route;
      silent.set(name, `${e.id} writes ${writes.join(', ')}`);
    }
    const unexplained = [...silent]
      .filter(([route]) => !(route in SILENT))
      .map(([route, what]) => `${route} — ${what}`);
    expect(unexplained).toEqual([]);
    expect(Object.keys(SILENT).filter((r) => !silent.has(r))).toEqual([]);
  });

  it('from every function that moves people about', () => {
    const quiet = graph.functions.filter(
      (f) =>
        !/^(migrations|audit-log)\//.test(file(f)) &&
        ASKED_ABOUT.some((w) => f.writes.has(w)) &&
        ![
          ...reached(
            f,
            (x) =>
              file(x) === file(f) || file(x) === 'assignments/slot-journal.ts',
          ),
        ].some((x) => x.logs),
    );
    expect(
      quiet.map((f) => f.id).filter((id) => !(id in SAID_ELSEWHERE)),
    ).toEqual([]);
    const ids = new Set(quiet.map((f) => f.id));
    expect(Object.keys(SAID_ELSEWHERE).filter((id) => !ids.has(id))).toEqual(
      [],
    );
  });
});
