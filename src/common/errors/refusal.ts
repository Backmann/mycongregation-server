import { BadRequestException, type ValidationError } from '@nestjs/common';

/**
 * EVERY code a refusal may carry (13 October 2026).
 *
 * The app shows a refusal in the reader's own language by its CODE: the
 * English `message` stays beside it for the versions of the app already on
 * phones, and for the server's own log, but nobody in a hall should have to
 * read «weekStartDate must be a Monday.». Until now each section that cared
 * kept its own few codes and its own table in the app, and three hundred
 * refusals had none at all.
 *
 * The list lives here, in one place, like the notification types:
 *  - the server's test (refusal-codes.spec.ts) reads the source and fails
 *    when a code is thrown that is not on this list, and counts the refusals
 *    still without a code so that the number can only go down;
 *  - the app's gate (scripts/check-server-refusals.mjs) reads this file and
 *    fails when a code has no words in ru, de and en.
 *
 * One per line, in quotes — the app's gate reads them as text.
 */
export const REFUSAL_CODES = [
  // ---- said by the shared machinery ----
  'INVALID_FIELD',
  'NEEDS_RESPONSIBILITY',
  'REPERTOIRE_CHANGED',
  'NEEDS_ROLE',
  // ---- the screen on the stage (common/stage.ts) ----
  'STAGE_SCREEN_ONLY',
  'STAGE_PIN_WRONG',
  'STAGE_PIN_INVALID',
  'STAGE_ACCOUNT_FIXED',
  'NO_SUCH_GROUP',
  'NO_SUCH_PUBLISHER',
  // An inactive publisher is given no task; the words name no standing.
  'PERSON_NOT_ASSIGNABLE',
  // ---- the midweek meeting guidelines (assignments/meeting-guidelines.ts) ----
  'PART_NEEDS_BROTHER',
  'PART_NEEDS_ELDER',
  'PART_NEEDS_ELDER_OR_SERVANT',
  'PART_NO_ASSISTANT',
  // A part of one meeting put into another (rights review, 21 November 2026).
  'PART_NOT_IN_MEETING',
  'ASSISTANT_SAME_GENDER',
  'STUDENT_NOT_APPROVED',
  'SIGNUP_UNAVAILABLE',
  // The standing comes from the reports only; no status by hand.
  'STATUS_BY_REPORTS_ONLY',
  // An administrator sees everything, so only an elder may be one.
  'ADMIN_ELDERS_ONLY',
  'SPAN_INVALID',
  'WEEK_NOT_MONDAY',
  // ---- a meeting moved for one week (meeting-moves) ----
  'MOVE_OUTSIDE_WEEK',
  'MOVE_OTHER_MEETING_DAY',
  'MOVE_CHANGED_EVENT_DAY',
  'MOVE_SAME_AS_USUAL',
  'MOVE_NOT_HELD',
  'MOVE_VISIT_WEEK',
  'MOVE_NOT_FOUND',
  'MOVE_PAST_NEEDS_COORDINATOR',
  'MOVE_ATTENDANCE_CLASH',
  // An event «with changes» on a meeting moved for that week.
  'EVENT_MEETING_MOVED',
  // ---- field-service meetings ----
  'FS_PAST_LOCKED',
  'FS_CANCELLED',
  'FS_DAY_TAKEN',
  'FS_CONFLICT',
  'FS_DRAFT_NOT_CANCELLABLE',
  'FS_ALREADY_CANCELLED',
  'FS_NOT_CANCELLED',
  'PROGRAMME_PAST_LOCKED',
  'PROGRAMME_FIX_FORBIDDEN',
  'NOTICE_NO_EVENING',
  'FS_GENERAL_AND_GROUP',
  'FS_VISIT_NEEDS_GROUP',
  'FS_NOT_A_CONDUCTOR',
  'FS_SLOT_NO_OCCURRENCE',
  'FS_GENERAL_NEEDS_ADDRESS',
  'FS_GENERATE_RETIRED',
  // ---- duties ----
  'DUTIES_PAST_LOCKED',
  'DUTIES_NO_MEMORIAL',
  'DUTIES_NO_SPECIAL_MEETING',
  // A special meeting of a visit (R-12).
  'SPECIAL_MEETING_PARENT',
  'SPECIAL_MEETING_OUTSIDE_VISIT',
  'SPECIAL_MEETING_ADDRESS',
  'SPECIAL_MEETING_WEEK_TAKEN',
  'SPECIAL_MEETING_NOTHING_TO_REPLACE',
  'SPECIAL_MEETING_EXISTS',
  'SPECIAL_MEETING_VISIT_GONE',
  'SPECIAL_MEETING_OWN',
  'SPECIAL_MEETING_LATE',
  'DUTIES_MEETING_NOT_HELD',
  'DUTY_ONLY_OWN_RENAME',
  'DUTY_ONLY_OWN_REMOVE',
  'DUTY_PLACES_INVALID',
  'DUTY_PLACE_NOT_FOUND',
  'MONTH_INVALID',
  // ---- the Memorial ----
  'MEMORIAL_PAST_LOCKED',
  // ---- the circuit overseer's visit ----
  'CO_VISIT_PAST_LOCKED',
  'CO_VISIT_SCHEDULE_CLOSED',
  'CO_VISIT_WEEK_TAKEN',
  // Starting from the last visit: only on an empty week, and only when one exists.
  'CO_VISIT_TEMPLATE_NOT_EMPTY',
  'CO_VISIT_TEMPLATE_NO_SOURCE',
  'CO_VISIT_PASTORAL_ELDERS',
  'CO_VISIT_NO_WIFE',
  'CO_VISIT_WIFE_COMES',
  // ---- special events ----
  'EVENT_CHANGE_EMPTY',
  'EVENT_END_BEFORE_START',
  'EVENT_LINK_INVALID',
  'EVENT_MEMORIAL_NEEDS_TIME',
  'EVENT_MEMORIAL_TAKEN',
  'EVENT_MOVED_INTO_PAST',
  'EVENT_PAST_ADMIN_ONLY',
  'EVENT_PAST_LOCKED',
  'EVENT_TIME_INVALID',
  'EVENT_TIME_ORDER',
  'EVENT_DATE_INVALID',
  'EVENT_TOO_LONG',
  'EVENT_TITLE_NEEDED',
  'EVENT_TYPE_UNKNOWN',
  'EVENT_TYPE_LOCKED',
  'EVENT_SPECIAL_TALK_IN_JOURNAL',
  // ---- accounts and signing in ----
  'BAD_EMAIL',
  'BAD_LOGIN_NAME',
  'INVITE_INVALID',
  'LOGIN_NAME_TAKEN',
  'LOGIN_SHARED_EMAIL',
  'RATE_LIMITED',
  // Sign-in on another device by code (3 December 2026).
  'SIGN_IN_CODE_INVALID',
  'SIGN_IN_CODE_OLD',
  'SIGN_IN_CODE_WAIT',
  'SIGN_IN_CODE_INACTIVE',
  'SIGN_IN_CODE_STAGE',
  'WEAK_PASSWORD',
  'OWNER_PROTECTED',
  'OWN_ROLE',
  'OWN_DEACTIVATION',
  // An administrator's «выйти везде» is for others; one's own are ended from «Где вы вошли» (6 December 2026).
  'SESSIONS_OWN',
  'LAST_ACTIVE_ADMIN',
  // ---- shared, second stage ----
  'NO_OWN_CARD',
  'NOTHING_TO_SAVE',
  'END_BEFORE_START',
  // ---- service reports ----
  'REPORT_STUDENT',
  'REPORT_MONTH_CLOSED',
  'REPORT_ON_BEHALF_FORBIDDEN',
  'REPORT_NOT_EDITABLE',
  'REPORT_ONLY_OWN',
  'REPORT_COLLECTION_OVER',
  'REPORT_GROUP_FORBIDDEN',
  'S21_STUDENT',
  'REPORT_COLLECTION_FORBIDDEN',
  // R-41: «in our congregation since» before the reports, and a student who
  // starts to report.
  'MEMBER_SINCE_CHECK_FORBIDDEN',
  'NO_MEMBER_SINCE',
  'NOT_A_STUDENT',
  'REPORT_SUMMARY_FORBIDDEN',
  'PIONEER_REVIEW_FORBIDDEN',
  'REPORT_CLOSE_FORBIDDEN',
  'REPORT_FORM_MISMATCH',
  'REPORT_MONTH_NOT_OVER',
  'REPORT_HOURS_REQUIRED',
  'REPORT_SERVED_REQUIRED',
  // ---- cart witnessing ----
  'CART_WINDOW_TOO_SHORT',
  'CART_NO_SUCH_LOCATION',
  'CART_WEEK_NOT_DRAFT',
  'CART_WHO_ONE',
  'CART_WEEK_CLOSED',
  'CART_SLOT_FULL',
  'CART_ALREADY_ASSIGNED',
  'CART_WEEK_NOT_COLLECTING',
  'CART_NOT_ELIGIBLE',
  'CART_WEEK_NO_REQUESTS',
  // The stand made ready for use (2 November 2026).
  'CART_LOCATION_IN_USE',
  'CART_NOTHING_TO_COPY',
  'CART_WEEK_HAS_PEOPLE',
  'CART_NOT_APPROVED',
  'CART_NOT_BAPTIZED',
  'CART_SLOT_CANCELLED',
  'CART_ALREADY_OFF',
  'CART_TIME_CLASH',
  'CART_SLOT_PAST',
  'CART_DAY_LOCKED',
  'CART_DAY_HAS_PEOPLE',
  // A day or week people asked for is called off, not deleted; «Отменить»
  // after deleting the layout (3 December 2026).
  'CART_DAY_HAS_REQUESTS',
  'CART_WEEK_HAS_REQUESTS',
  'CART_WEEK_TAKEN',
  'CART_NOT_RESTORABLE',
  'CART_UNDO_EXPIRED',
  'CART_PLACE_GONE',
  'CART_DAY_TAKEN',
  'CART_ALREADY_REQUESTED',
  'CART_BAD_SPAN',
  'CART_PARTNER_UNKNOWN',
  'CART_DAYS_PAST',
  'CART_WEEK_EMPTY',
  'CART_BAD_DEADLINE',
  // ---- publishers ----
  'HAS_APP_ACCESS',
  'ACCESS_PASSWORD_OR_INVITE',
  'PIONEER_NOT_BAPTIZED',
  'PUBLISHER_ALREADY_REMOVED',
  'PUBLISHER_HAS_HISTORY',
  'PUBLISHER_NOT_REMOVED',
  'PUBLISHER_CARD_CLOSED',
  // ---- auxiliary pioneers, the pioneer school ----
  'AUX_PIONEERS_FORBIDDEN',
  'AUX_OVERLAP',
  'AUX_PERMANENT_PIONEER',
  'AUX_MONTH_CLOSED',
  'AUX_REMOVE_STARTED',
  'AUX_NORM_NOT_ALLOWED',
  'AUX_NORM_OUTSIDE',
  'AUX_APP_MONTHS',
  'AUX_APP_MONTH_PAST',
  'AUX_APP_CONFIRM',
  'AUX_APP_COMMITTEE_INCOMPLETE',
  'AUX_APP_PENDING_EXISTS',
  'AUX_APP_ANSWERED',
  'AUX_APP_COMMITTEE_ONLY',
  'AUX_APP_DECIDED',
  'AUX_APP_OWN',
  'AUX_APP_ALREADY_ANSWERED',
  'AUX_APP_NO_SEAT',
  'AUX_APP_TOO_EARLY',
  'AUX_APP_PAPER_SECRETARY',
  'AUX_APP_SIGNERS',
  'AUX_STOP_NONE',
  'AUX_STOP_MONTH',
  'AUX_RANGE_TOO_LONG',
  'SERVICE_LOG_NO_CARD',
  'SERVICE_LOG_DAY_FULL',
  'SERVICE_LOG_FUTURE',
  'SERVICE_LOG_MONTH_CLOSED',
  'SERVICE_LOG_NOT_YOURS',
  'SERVICE_LOG_REPORTED',
  'SCHOOL_FOR_ELDERS',
  'SCHOOL_ONLY_OWN_ROLE',
  // ---- absences, annual report, assignments, the journal ----
  'ABSENCE_ONLY_OWN',
  'ANNUAL_YEAR_NOT_OVER',
  'SENT_DAY_AHEAD',
  'SWAP_SAME_WEEK',
  'NOT_REVERTABLE',
  // ---- signing in, one's own account ----
  'BOOTSTRAP_DONE',
  'RESET_LINK_INVALID',
  'ACCOUNT_NOT_ERASABLE',
  'LAST_OWNER',
  'LAST_ADMIN',
  'WRONG_PASSWORD',
  'PASSWORD_NOT_SET',
  'CARD_TAKEN',
  // ---- merging two cards of one person (1 November 2026) ----
  'MERGE_SAME_CARD',
  'MERGE_BLOCKED',
  'MERGE_PLAN_CHANGED',
  'MERGE_ACCOUNT_ADMIN_ONLY',
  'MERGE_CHOICE_MISSING',
  'MERGE_SELF_CHECK',
  'MERGE_NOT_UNDOABLE',
  'MERGE_KEPT_DEPARTED',
  'MERGE_BIRTH_DATES_DIFFER',
  'MERGE_GENDER_DIFFERS',
  'MERGE_FAILED',
  // A screen still holding a card that was merged into another.
  'CARD_MERGED',
  'PUSH_TOKEN_INVALID',
  // ---- cleaning ----
  'CLEANING_PLAN_FORBIDDEN',
  'CLEANING_GENERAL_FORBIDDEN',
  'CLEANING_OUTSIDE_WEEK',
  'CLEANING_NOT_ASSIGNED',
  'CLEANING_DONE_FORBIDDEN',
  'CLEANING_DONE_OUT_OF_TIME',
  'CLEANING_GROUP_UNKNOWN',
  'CLEANING_NOT_MONDAY',
  'CLEANING_NOT_GENERAL',
  'CLEANING_COVERED_BY_GENERAL',
  // ---- talks, local needs, the elders' agenda ----
  'TALK_SLOT_NOBODY',
  'TALK_WEEK_TAKEN',
  // Put away by the application (a visit, a move), not deleted: no undo.
  'TALK_NOT_RESTORABLE',
  // «Отменить» after a delete (30 November 2026): what the application took
  // away itself does not come back; a begun period only for those who may
  // delete one.
  'AUX_NOT_RESTORABLE',
  'AUX_RESTORE_STARTED',
  'AUX_PUBLISHER_GONE',
  'FS_NOT_RESTORABLE',
  'DUTY_NOT_RESTORABLE',
  'DUTY_SLOT_TAKEN',
  'DUTY_SHEET_CHANGED',
  'DUTY_UNDO_EXPIRED',
  'TASK_RAISED_AGAIN',
  'NO_CALL_UNDO_EXPIRED',
  'TERRITORY_LINE_UNDO_EXPIRED',
  'SCHEDULE_VERSION_TAKEN',
  'ANNOUNCEMENT_BACK_ALREADY',
  'CONDUCT_RUN_STARTED_AGAIN',
  'SCHOOL_ROLE_NOT_RESTORABLE',
  'TALK_SWAP_VISIT_WEEK',
  'TALK_MOVE_VISIT_WEEK',
  'TALKS_SET_ASIDE_FORBIDDEN',
  'TALK_NUMBER_TAKEN',
  'LOCAL_NEEDS_FOR_ELDERS',
  'LOCAL_NEEDS_NO_PROGRAMME',
  'LOCAL_NEEDS_NOT_A_PART',
  'AGENDA_FORBIDDEN',
  // ---- attendance, the meeting schedule, groups ----
  'ATTENDANCE_FORBIDDEN',
  'ATTENDANCE_NEEDS_FIGURE',
  'ATTENDANCE_NEGATIVE',
  'ATTENDANCE_ONLINE_TOO_MANY',
  'ATTENDANCE_NOT_FOUND',
  'ATTENDANCE_MOVE_TARGET',
  'ATTENDANCE_ALREADY_RECORDED',
  'ATTENDANCE_FUTURE',
  'ATTENDANCE_NOT_A_MEETING',
  'ATTENDANCE_YEAR_INVALID',
  'CONDUCT_RUN_FORBIDDEN',
  'CONDUCT_RESULT_FORBIDDEN',
  'CONDUCT_LIVE_FORBIDDEN',
  'CONDUCT_LIVE_NOT_YOURS',
  'CONDUCT_MEETING_OVER',
  'CONDUCT_RESULT_KEPT',
  'CONDUCT_NOT_TODAY',
  'CLOSING_PRAYER_NO_GUEST',
  'CLOSING_PRAYER_OTHER_GUEST',
  'CONDUCT_PRACTICE_AFTER_START',
  'CONDUCT_RESULT_EARLY',
  'SCHEDULE_PAST_NEEDS_CONFIRM',
  'SCHEDULE_VERSION_IN_FORCE',
  'GROUP_ALREADY_REMOVED',
  'GROUP_NOT_REMOVED',
  'RESPONSIBILITY_OWN_ASSISTANT',
  'RESPONSIBILITY_ELDERS_ONLY',
  'GROUP_LEADER_SISTER',
  // ---- elsewhere, coded before this list existed ----
  'ABSENCE_FROM_TRIP',
  'ABSENCE_FROM_SCHOOL',
  'ABSENCE_FROM_EVENT',
  'ABSENCE_ENDS_BEFORE_START',
  'PIONEER_KIND_CHANGE_DATE',
  'PIONEER_KIND_CORRECTION_INVALID',
  // ---- the pioneer history on the card (30 October 2026) ----
  'PIONEER_SPELL_NOT_FOUND',
  'PIONEER_SPELL_OPEN',
  'PIONEER_SPELL_INVALID',
  'PIONEER_SPELL_ORDER',
  'PIONEER_SPELL_FUTURE',
  'PIONEER_SPELL_OVERLAP',
  'PIONEER_END_BEFORE_START',
  'PIONEER_END_FUTURE',
  'PIONEER_NO_QUOTA_NOT_REGULAR',
  'PIONEER_NO_QUOTA_DATE',
  // ---- assignments on a meeting that is not held (8 November 2026) ----
  'NOT_HELD_MEETING_HELD',
  'NOT_HELD_NOTHING_CHOSEN',
  'NOT_HELD_NOTHING_LEFT',
  'NOT_HELD_PAST',
  'NOT_HELD_ALREADY_RESTORED',
  // ---- the annual meeting with the pioneers (S-211) ----
  'PIONEER_MEETING_NOT_FOUND',
  'PIONEER_MEETING_INVALID',
  'PIONEER_MEETING_NOT_APPOINTED',
  'PIONEER_MEETING_NO_CONDUCTOR',
  'PIONEER_MEETING_SAME_CONDUCTOR',
  'PIONEER_MEETING_OUT_OF_SEASON',
  'PIONEER_MEETING_SEASON_TAKEN',
  'PIONEER_MEETING_PAST_LOCKED',
  'ALREADY_MERGED',
  'NOT_A_MISSED_VISIT',
  'NOT_MERGED_HERE',
  'NO_MERGE_RECORD',
  'OTHER_GROUP',
  'REPORT_EXISTS',
  'REPORT_EXISTS_ELSEWHERE',
  'SAME_CARD',
  'SAME_SPEAKER',
  'WEEK_ALREADY_PAST',
  'PRINT_DOC_EMPTY',
  'PRINT_DOC_TOO_LARGE',
  // ---- territories ----
  'TERRITORY_IMPORT_CLOSED',
  'TERRITORY_GEOMETRY',
  'TERRITORY_NUMBER_TWICE',
  'TERRITORY_UNKNOWN',
  'TERRITORY_DATES',
  'TERRITORY_HOLDER_UNKNOWN',
  'TERRITORY_TWO_OPEN',
  'TERRITORY_NONE',
  // Giving out and taking back (11 November 2026).
  'TERRITORY_NOT_OPEN',
  'TERRITORY_HELD',
  'TERRITORY_ENDED',
  'TERRITORY_EXTENDED',
  'TERRITORY_PAST_YEAR',
  // Given out on a day before it last came back (4 December 2026): `on`.
  'TERRITORY_GIVE_BEFORE_BACK',
  // Given out with a day to return it by that has already passed.
  'TERRITORY_DUE_PASSED',
  // A line before the day the territory got its present borders from a cut,
  // a join or as a new one (4 December 2026): `on`.
  'TERRITORY_BEFORE_SHAPE',
  // The last-worked day off the paper sheet is outside its window: `from`,
  // `before` (4 December 2026).
  'TERRITORY_LAST_WORKED_RANGE',
  // «Отменить» after «Обработан» / «Вернуть» too late, or after a later
  // step on the line (4 December 2026).
  'TERRITORY_END_UNDO_EXPIRED',
  'TERRITORY_CHANGED',
  'TERRITORY_HELD_SHAPE',
  'TERRITORY_OVERLAP',
  'TERRITORY_NOT_NEIGHBOUR',
  'TERRITORY_NOTHING_TO_UNDO',
  'TERRITORY_LINE_BAD',
  'TERRITORY_LINE_NOT_THROUGH',
  'TERRITORY_LINE_MANY',
  'TERRITORY_NOT_TOUCHING',
  'TERRITORY_JOIN_HOLE',
  /** The clipping gave up on these outlines (15 November 2026). */
  'TERRITORY_JOIN_FAILED',
  /** The draft of re-cutting (15 November 2026). */
  'TERRITORY_IN_PROPOSAL',
  'TERRITORY_RECUT_PARTS',
  'TERRITORY_RECUT_MEASURE',
  'TERRITORY_RECUT_NO_FIGURES',
  /** Saved by someone else while the lines were moved (16 November 2026). */
  'TERRITORY_RECUT_STALE',
  /** Applying a decided proposal (16 November 2026, step 5). */
  'TERRITORY_RECUT_NOT_READY',
  'TERRITORY_RECUT_NO_CALLS',
  'TERRITORY_HELD_FOR_RECUT',
  'TERRITORY_UNDO_GIVEN',
  'TERRITORY_NOT_FOR_MEETING',
  // «Не посещать» kept by hand (12 November 2026).
  'TERRITORY_NO_CALL_TWICE',
  // Moved with a border drawn again (13 November 2026).
  'TERRITORY_NO_CALL_MOVE',
  // The list of a business territory (13 November 2026).
  'TERRITORY_NOT_BUSINESS',
  'TERRITORY_BUSINESSES_MANY',
  'TERRITORY_BUSINESS_OUTSIDE',
  'TERRITORY_NOT_GIVEN',
  // a territory divided between groups (13 November 2026)
  'TERRITORY_SPLIT_EXISTS',
  'TERRITORY_SPLIT_NOT_YOURS',
  // «Отменить» refused (undo stage 3, 3 December 2026)
  'TERRITORY_BUSINESS_BACK_ALREADY',
  'TERRITORY_RECUT_GONE',
  'TERRITORY_RECUT_UNDO_EXPIRED',
  'TERRITORY_NO_STREETS',
  'TERRITORY_ALL_WALKED',
  'TERRITORY_SPLIT_BUSINESS',
  'TERRITORY_PART_STARTED',
  // 17 November 2026: a holder returns or hands on only through the keeper;
  // a request for a territory, and what stops one.
  'TERRITORY_ASK_KEEPER',
  'TERRITORY_ASK_OVERDUE',
  'TERRITORY_ASK_OPEN',
  'TERRITORY_BOUNDARY_S54',
  'TERRITORY_BOUNDARY_S54_DATE',
  'TERRITORY_AWAITS_RECUT',
  // ---- the folder for the circuit overseer, S-61 (co-visit-folder) ----
  'FOLDER_NO_ACCESS',
  'FOLDER_NOT_A_VISIT',
  'FOLDER_MARK_INVALID',
  'FOLDER_ANSWER_INVALID',
  'FOLDER_ANSWERS_ERASED',
  'FOLDER_PAGE2_INCOMPLETE',
  // ---- announcements read at the meetings (24 November 2026) ----
  'ANNOUNCEMENT_NOT_FOUND',
  'ANNOUNCEMENT_CHAIRMAN_ONLY',
  'ANNOUNCEMENT_ALREADY_ADDED',
  'ANNOUNCEMENT_ORDER_INCOMPLETE',
  'ANNOUNCEMENT_MEETING_NOT_AHEAD',
  'ANNOUNCEMENT_MEETING_NOT_HELD',
  'ANNOUNCEMENT_WEEK_GONE',
  'ANNOUNCEMENT_SUGGESTION_GONE',
  'ANNOUNCEMENT_SUGGESTION_MOVED',
  'ANNOUNCEMENT_TEMPLATE_TOKEN',
  // ---- the general cleaning is an event (25 November 2026) ----
  'CLEANING_GENERAL_IS_EVENT',
  'EVENT_GENERAL_CLEANING_ONLY',
  // The service overseer and his assistant keep the campaign only (Memorial R-40).
  'EVENT_CAMPAIGN_ONLY',
  // Two narrow rights at once: the kinds he keeps, listed (`kinds`).
  'EVENT_KINDS_ONLY',
  // «15 часов подсобным» on a campaign: an elder's decision.
  'EVENT_REDUCED_HOURS_ELDERS',
  // ---- tasks done by the doer himself (R-12, 3 December 2026) ----
  // Somebody else's «Сделано» (one is enough) or the body closed it first.
  'TASK_CLOSED',
  // He is no longer among those it is for (the office changed hands).
  'NOT_ON_TASK',
] as const;

export type RefusalCode = (typeof REFUSAL_CODES)[number];

/**
 * The body of a refusal: its code, the English sentence as before, and
 * whatever the reader's words need — a date, a list of responsibilities.
 *
 *   throw new ConflictException(refusal('FS_PAST_LOCKED', '…', { date }));
 */
export function refusal(
  code: RefusalCode,
  message: string,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ...params, code, message };
}

/**
 * A field the request got wrong, said by its NAME and the RULE it broke —
 * not by the library's English sentence.
 *
 * The ValidationPipe used to answer «address must be shorter than or equal
 * to 255 characters»; the sentence stays in `message` for older apps, and
 * `fields` says the same thing in a form the app can put into words:
 * `[{ field: 'address', rules: ['maxLength'] }]`. Nested fields keep their
 * path — `slots.2.startTime`.
 */
export function validationRefusal(
  errors: ValidationError[],
): BadRequestException {
  const fields: { field: string; rules: string[] }[] = [];
  const messages: string[] = [];
  const walk = (list: ValidationError[], prefix: string) => {
    for (const e of list) {
      const path = prefix ? `${prefix}.${e.property}` : e.property;
      if (e.constraints) {
        fields.push({ field: path, rules: Object.keys(e.constraints) });
        messages.push(...Object.values(e.constraints));
      }
      if (e.children && e.children.length > 0) walk(e.children, path);
    }
  };
  walk(errors, '');
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    code: 'INVALID_FIELD' satisfies RefusalCode,
    message: messages,
    fields,
  });
}
