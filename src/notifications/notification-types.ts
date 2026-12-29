/**
 * EVERY `data.type` a notification may carry.
 *
 * The type is what a tap is led by: the app has a table from type to screen
 * (lib/push-notifications.ts, and a second copy in the service worker). The
 * two sides were never compared, and on 3 October 2026 four types turned out
 * to lead nowhere — «задача на завтра» among them, from the very first day.
 *
 * So the list lives here, in one place. The gateway reports a type that is
 * not on it, and the app's gate (scripts/check-notification-routes.mjs) reads
 * this file and fails when a type has no destination. A new kind of
 * notification is therefore three lines in three places, and forgetting any
 * of them is caught before it ships.
 *
 * One per line, in quotes — the app's gate reads them as text.
 */
export const NOTIFICATION_TYPES = [
  // A new sign-in by code, or a code an administrator made (3 December 2026).
  'sign_in_new',
  // An administrator made or unmade (users audit, 6 December 2026).
  'admin_changed',
  'publisher_status_change',
  'task_assigned',
  'task_tomorrow',
  'task_soon',
  'task_overdue',
  'agenda_approved',
  'elders_meeting_tomorrow',
  'report_reminder',
  'schedule_published',
  'schedule_changed',
  'memorial_published',
  'memorial_tomorrow',
  'special_event',
  'special_talk',
  'field_service_meeting',
  'cleaning_after_meeting',
  'cleaning_weekly_monday',
  'cleaning_weekly_planned',
  // The weekly cleaning made visible (cleaning R-03, 5 December 2026): the
  // day chosen, changed or taken off — to the group; «choose the day» — to
  // its leaders a week before; still no day on Thursday — to them and the
  // coordinator.
  'cleaning_weekly_day',
  'cleaning_weekly_pick',
  'cleaning_weekly_no_day',
  // A general cleaning covers the group's week, or no longer does (R-11).
  'cleaning_weekly_covered',
  'cleaning_weekly_back',
  'cleaning_general_planned',
  'assignment_reminder',
  'meeting_gaps',
  'meeting_not_held',
  'cart_published',
  'cart_dobor_request',
  'cart_cancel',
  // The stand, made personal (2 November 2026): sign-up open for everyone
  // approved; put on, changed or taken off; who stands with one changed; a
  // partner who cannot come; a place free again; called off or on again;
  // and for whoever arranges — sign-up closing, a plan not published, a
  // town permit ending.
  'cart_open',
  'cart_assigned',
  'cart_changed',
  'cart_unassigned',
  'cart_crew_changed',
  'cart_partner_cancel',
  'cart_place_free',
  'cart_shift_cancelled',
  'cart_shift_restored',
  'cart_signup_reminder',
  'cart_collect_due',
  'cart_unpublished',
  'cart_permit',
  'outgoing_talk',
  // A trip of ours that needs a brother, or has come into question.
  'talk_exchange_attention',
  // A «Местные потребности» part still without a topic — the coordinator.
  'local_needs_reminder',
  // An application to serve as an auxiliary pioneer: for the committee and
  // an elder in an open place; and its approval, for the applicant.
  'aux_application',
  'aux_application_approved',
  // A publisher ended his own «until cancelled» — for the committee.
  'aux_stopped',
  // A month became auxiliary after his report came in without hours.
  'aux_report_hours',
  // The annual meeting of the elders with the pioneers — invited, conducting.
  'pioneer_meeting',
  // The folder for the circuit overseer (S-61): S-62, open items, delete files.
  'co_visit_folder',
  // The visit schedule: «вам назначено», «изменено», «вы больше не назначены».
  'co_visit',
  // Today's meeting still without its attendance figure, at 20:00.
  'attendance_due',
  // A quarter of an hour before the meeting, to whoever keeps its time.
  'timekeeper_soon',
  // A new kind of failure met in the app — for whoever runs the platform.
  'client_error',
  // The two people of a part agreeing when to prepare it — removed on 19
  // November 2026; kept so a notice still in a phone leads somewhere.
  'pair_prep',
  // The territories (11 November 2026): one's own — given out, due in two
  // weeks; and for the territory servant, one to take back.
  'territory',
  'territory_keeper',
  // «Не посещать» addresses up for review: keepers and service committee.
  'territory_review',
  'test',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

const KNOWN: ReadonlySet<string> = new Set(NOTIFICATION_TYPES);

export const isKnownNotificationType = (type: unknown): boolean =>
  typeof type === 'string' && KNOWN.has(type);
