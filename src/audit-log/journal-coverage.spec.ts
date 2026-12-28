import * as path from 'node:path';
import { readCallGraph, silentWriters, speaks } from '../../test/call-graph';

/**
 * NOTHING CHANGES IN SILENCE (R-05, 28 December 2026).
 *
 * The journal answers «who changed this», and until that day it could not
 * for forty routes: ten people moved to another group at once, the address a
 * new password is sent to, a new person's card, a month of reports opened
 * again. Nobody had decided so — each was simply forgotten.
 *
 * Every route and every nightly job is followed down to the first function
 * that sees to the journal itself. Whatever writes to the database before
 * that stands below with its reason, or fails here; so does a reason no
 * longer needed. The first version asked only whether a line was reached at
 * all, and a new person's card passed it on the status worked out for him
 * (independent review).
 *
 * What it still cannot see: a function that writes two things and tells of
 * one, an `if` between the change and the line, and a silent function called
 * by one that speaks (the second test looks at those where people are moved
 * about). Those are held by
 * test/db/journal-gaps.db-spec.ts.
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
  'ElderTaskCalendarLog',
]);

const OWN = "the person's own setting or device, nobody else's data";
const COMING_IN = 'coming in and going out; «last seen» says it on the account';
const WALK =
  'marks of a walk, kept with their time and gone with the territory';
const FOLDER =
  "the visit's folder says itself who ticked what and when; the answers are the elders' own, and an administrator may not be one";
const CONDUCT =
  "minutes and counsel of a meeting: the elders' own, kept for a short time and by themselves";
const TIDY = 'cleans up after its time; a line would keep what is to be gone';
const OWN_TASKS =
  "the app's own reminders among the elders' tasks; the task says what for";
const TOLD = 'remembers that a notice was sent, no change of any data';
const DRAFT = 'a draft of the desk, signed there; what is applied has its line';
const BY_CODE =
  "the new password itself has its line, and so has an administrator's invitation";

/** function → who says it instead, or why it need not be said. */
const UNSAID: Record<string, string> = {
  'duties/duties.service.ts#DutiesService.generateWeek':
    'the empty sheet the screen makes by itself; whoever is put on it has his line',
  'duties/duties.service.ts#DutiesService.movePlace':
    "the order of the sheet's rows; nobody's place changes",
  'memorial/memorial.service.ts#MemorialService.reorder':
    "the order of the lines; nobody's place changes",
  'announcements/announcements.service.ts#AnnouncementsService.mark':
    "the chairman's tick while he reads; it holds who and when itself",
  'announcements/convention-rules.service.ts#ConventionRulesService.ensureTask':
    OWN_TASKS,
  'announcements/convention-rules.service.ts#ConventionRulesService.placeScreens':
    'puts up and takes down the ready announcements of a convention by its date; the convention has its line',
  'announcements/convention-rules.service.ts#ConventionRulesService.removeScreens':
    'said by AnnouncementsService.journal, which it calls',
  'announcements/convention-rules.service.ts#ConventionRulesService.restoreScreens':
    'said by AnnouncementsService.journal, which it calls',
  'announcements/convention-rules.service.ts#ConventionRulesService.tidy':
    'puts up and takes down the ready announcements of a convention by its date; the convention has its line',
  'annual-report/annual-sent.service.ts#AnnualSentService.offerTask': OWN_TASKS,
  'assignments/assignments.service.ts#AssignmentsService.notifyChanges': TOLD,
  'assignments/programme-notice.service.ts#ProgrammeNoticeService.sendNow':
    TOLD,
  'auth/auth.service.ts#AuthService.bootstrap':
    'the very first account: there is no journal yet',
  'auth/auth.service.ts#AuthService.refresh': COMING_IN,
  'auth/auth.service.ts#AuthService.signRefreshToken': COMING_IN,
  'auth/end-sessions.ts#endCodesOf': COMING_IN,
  'auth/sign-in-code.service.ts#SignInCodeService.cancel': OWN,
  'auth/sign-in-code.service.ts#SignInCodeService.issue': OWN,
  'auth/sign-in-code.service.ts#SignInCodeService.redeem': OWN,
  'auxiliary-pioneers/aux-applications.service.ts#AuxApplicationsService.runFor':
    TOLD,
  'calendar-feed/calendar-feed.service.ts#CalendarFeedService.disconnect': OWN,
  'calendar-feed/calendar-feed.service.ts#CalendarFeedService.fresh': OWN,
  'calendar-feed/calendar-feed.service.ts#CalendarFeedService.markFetched':
    COMING_IN,
  'calendar-feed/calendar-feed.service.ts#CalendarFeedService.retire': OWN,
  'calendar-feed/calendar-feed.service.ts#CalendarFeedService.setOptions': OWN,
  'client-errors/client-errors.service.ts#ClientErrorsService.prune':
    'a fault of the app itself',
  'client-errors/client-errors.service.ts#ClientErrorsService.record':
    'a fault of the app itself',
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.answer':
    FOLDER,
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.daily':
    FOLDER,
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.filesDeleted':
    FOLDER,
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.folderOf':
    FOLDER,
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.handOver':
    FOLDER,
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.mark':
    FOLDER,
  'co-visit-folder/co-visit-folder.service.ts#CoVisitFolderService.setS62':
    FOLDER,
  'cart-weeks/cart-weeks.service.ts#CartWeeksService.tellPlanIn': TOLD,
  'notifications/notifications.service.ts#NotificationsService.prepare': TOLD,
  'co-visit-items/co-visit-notice.service.ts#CoVisitNoticeService.tick': TOLD,
  'conduct-live/conduct-live.service.ts#ConductLiveService.deleteExpired': TIDY,
  'conduct-live/conduct-live.service.ts#ConductLiveService.find': CONDUCT,
  'conduct-live/conduct-live.service.ts#ConductLiveService.take': CONDUCT,
  'conduct-live/conduct-live.service.ts#ConductLiveService.write': CONDUCT,
  'conduct-runs/conduct-averages.service.ts#ConductAveragesService.change':
    CONDUCT,
  'conduct-runs/conduct-runs.service.ts#ConductRunsService.deleteExpired': TIDY,
  'conduct-runs/conduct-runs.service.ts#ConductRunsService.drop': CONDUCT,
  'conduct-runs/conduct-runs.service.ts#ConductRunsService.restore': CONDUCT,
  'conduct-runs/conduct-runs.service.ts#ConductRunsService.save': CONDUCT,
  'field-service-meetings/field-service-automation.service.ts#FieldServiceAutomationService.closeTaskIfOpen':
    OWN_TASKS,
  'field-service-meetings/field-service-automation.service.ts#FieldServiceAutomationService.openTask':
    OWN_TASKS,
  'field-service-meetings/field-service-automation.service.ts#FieldServiceAutomationService.passFor':
    'remembers which month was prepared; the meetings made have their line',
  'field-service-meetings/field-service-template.service.ts#FieldServiceTemplateService.getSettings':
    'makes the empty settings row on first reading',
  'field-service-meetings/group-visit-tasks.service.ts#GroupVisitTasksService.create':
    OWN_TASKS,
  'field-service-meetings/group-visit-tasks.service.ts#GroupVisitTasksService.ensureForToday':
    OWN_TASKS,
  'local-needs/local-needs.service.ts#LocalNeedsService.pruneHistory': TIDY,
  'not-held/not-held.service.ts#NotHeldService.alert': TOLD,
  'not-held/not-held.service.ts#NotHeldService.alertHeldAgain': TOLD,
  'not-held/not-held.service.ts#NotHeldService.restore':
    'claims the record first; giveBack, which it calls, says what came back',
  'not-held/not-held.service.ts#NotHeldService.tellGivenBack': TOLD,
  'notifications/notification-reach.service.ts#NotificationReachService.reportState':
    OWN,
  'notifications/notification-reach.service.ts#NotificationReachService.setLadder':
    OWN,
  'pioneer-meetings/pioneer-meetings.service.ts#PioneerMeetingsService.syncTask':
    OWN_TASKS,
  'pioneer-school/pioneer-school.service.ts#PioneerSchoolService.syncAbsencesForSchool':
    'absences that follow the places of a school; each place has its line',
  'publishers/card-merge.service.ts#CardMergeService.execute':
    'said by merge once it stands; the preview is always undone',
  'retention/retention.service.ts#RetentionService.applyDated': TIDY,
  'server-errors/server-errors.ts#ServerErrors.prune': TIDY,
  'service-log/service-log.service.ts#ServiceLogService.prune': TIDY,
  'service-log/service-log.service.ts#ServiceLogService.put':
    "a person's own hours, seen by nobody else",
  'service-log/service-log.service.ts#ServiceLogService.remove':
    "a person's own hours, seen by nobody else",
  'special-events/event-notifications.service.ts#EventNotificationsService.tellOne':
    'remembers what people were told about an event; the change itself has its line',
  'special-events/school-absences.service.ts#SchoolAbsencesService.syncIn':
    'absences that follow a school; the invitation has its line',
  'tasks/admin-not-elder.service.ts#AdminNotElderService.sync': OWN_TASKS,
  'tasks/calendar-tasks.service.ts#CalendarTasksService.ensureForToday':
    OWN_TASKS,
  'tasks/inactive-holds.service.ts#InactiveHoldsService.sync': OWN_TASKS,
  'tasks/memorial-campaign.service.ts#MemorialCampaignService.sync': OWN_TASKS,
  'tasks/memorial-details.service.ts#MemorialDetailsService.sync': OWN_TASKS,
  'tasks/possible-duplicate.service.ts#PossibleDuplicateService.sync':
    OWN_TASKS,
  'territories/territory-assignments.service.ts#TerritoryAssignmentsService.paper':
    'whether a paper copy is wanted: a tick on the desk, gone with the territory',
  'territories/territory-businesses.service.ts#TerritoryBusinessesService.mark':
    WALK,
  'territories/territory-recut.service.ts#TerritoryRecutService.recutOf': DRAFT,
  'territories/territory-recut.service.ts#TerritoryRecutService.remark': DRAFT,
  'territories/territory-recut.service.ts#TerritoryRecutService.unremark':
    DRAFT,
  'territories/territory-recut.service.ts#TerritoryRecutService.workOutWalks':
    DRAFT,
  'territories/territory-splits.service.ts#TerritorySplitsService.move': WALK,
  'territories/territory-splits.service.ts#TerritorySplitsService.setMark':
    WALK,
  'territories/territory-splits.service.ts#TerritorySplitsService.takeInto':
    WALK,
  'users/users.service.ts#UsersService.issueCode': BY_CODE,
  'users/users.service.ts#UsersService.noteFailedLogin': COMING_IN,
  'users/users.service.ts#UsersService.revokeAllSessions':
    'ends sign-ins with the password that changed; the password has its line',
  'users/users.service.ts#UsersService.touchLastLogin': COMING_IN,
  'users/users.service.ts#UsersService.updateUiLanguage': OWN,
};

/** The same for functions the walk meets only after somebody has spoken. */
const UNSAID_DEEPER: Record<string, string> = {
  'presence/presence.service.ts#PresenceService.touch': COMING_IN,
  'users/users.service.ts#UsersService.setPasswordResetToken': BY_CODE,
  'users/users.service.ts#UsersService.revokeInvitation':
    'said by PublishersService.revokeInvite',
  'special-events/co-visit-template.service.ts#CoVisitTemplateService.foldStrays':
    'said by logWeek, which compares the whole week',
  'talk-exchange/talk-exchange.service.ts#TalkExchangeService.releaseSlot':
    'only the hidden link to a card; nothing a reader sees',
  'duties/duties.service.ts#DutiesService.putBack':
    'said by the restore that calls it',
  'mwb-import/mwb-import.service.ts#MwbImportService.importWeek':
    'said by the import once for all its weeks',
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

describe('the journal hears of every change', () => {
  const graph = readCallGraph(path.join(__dirname, '../..'));

  it('reads the server at all', () => {
    // A guard that found nothing would pass for ever.
    expect(graph.entries.length).toBeGreaterThan(600);
    const by = (end: string) =>
      graph.functions.find((f) => f.id.endsWith(end))!;
    expect(by('#SongsService.update').writes.has('Song')).toBe(true);
    expect(speaks(by('#SongsService.update'))).toBe(true);
    // Its callee logs a change of its own, which says nothing about this.
    expect(by('#PublishersService.recomputeStatus').writes.size).not.toBe(0);
  });

  it('from every route and every nightly job', () => {
    const met = new Map<string, string>();
    for (const e of graph.entries) {
      for (const f of silentWriters(e)) {
        const writes = [...f.writes].filter((w) => !DELIVERY.has(w));
        if (writes.length) met.set(f.id, `${writes.join(', ')} (${e.route})`);
      }
    }
    const unexplained = [...met]
      .filter(([id]) => !(id in UNSAID))
      .map(([id, what]) => `${id} writes ${what}`);
    expect(unexplained).toEqual([]);
    expect(Object.keys(UNSAID).filter((id) => !met.has(id))).toEqual([]);
  });

  it('from every function that moves people about', () => {
    const quiet = graph.functions
      .filter(
        (f) =>
          !/^(migrations|audit-log)\//.test(f.id) &&
          ASKED_ABOUT.some((w) => f.writes.has(w)) &&
          !speaks(f),
      )
      .map((f) => f.id);
    expect(
      quiet.filter((id) => !(id in UNSAID) && !(id in UNSAID_DEEPER)),
    ).toEqual([]);
    expect(
      Object.keys(UNSAID_DEEPER).filter((id) => !quiet.includes(id)),
    ).toEqual([]);
  });
});
