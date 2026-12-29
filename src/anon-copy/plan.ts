/**
 * The inventory of the anonymised copy: what happens to every field of the
 * database when a copy is made for testing.
 *
 * It is an allow-list. A field that is not written here is not copied — and
 * the copy is refused until it is: see plan.spec.ts (every field the code
 * knows) and the same check against the real database in cli.ts. So a field
 * added half a year from now cannot slip into a copy by being forgotten;
 * somebody has to decide about it here first.
 *
 * The decisions were agreed with the owner on 6 October 2026:
 *  - a name is replaced by an invented one, the same everywhere;
 *  - text a person typed is replaced by a numbered stand-in or removed;
 *  - contacts are removed (they are stored encrypted and are never even
 *    decrypted here: the copy is made without the key);
 *  - text from the publications and from the code, dates, numbers and the
 *    links between records are copied;
 *  - «deaf», «blind» and «in prison» are set to «no» for everybody.
 */

export type Rule =
  /** As it is. */
  | 'copy'
  /** Removed: nothing in its place. */
  | 'null'
  /** «No», whatever it was. */
  | 'false'
  /** A first name; the row's own `gender` decides which list it comes from. */
  | 'first'
  /** A wife's first name. */
  | 'wife'
  | 'last'
  /** A whole name in one field, replaced word by word. */
  | 'full'
  /** Text that may have a surname inside: only the surname is replaced. */
  | 'scrub'
  /** Kept only when it points at jw.org. */
  | 'url'
  /** Kept only when it is a clock time and nothing else. */
  | 'time'
  | 'email'
  | 'login'
  /** An event's title, said again from its type. */
  | 'eventTitle'
  /** The circuit visit's undo plan: names inside by the rules above. */
  | 'revert'
  /** A speaker merge record: known keys only. */
  | 'merge'
  /** A numbered stand-in; the same real value gets the same number. */
  | `label:${string}`;

export type TablePlan = 'skip' | Record<string, Rule>;

function as(rule: Rule, columns: string): Record<string, Rule> {
  const out: Record<string, Rule> = {};
  for (const c of columns.split(/\s+/).filter(Boolean)) out[c] = rule;
  return out;
}

function table(...parts: Record<string, Rule>[]): Record<string, Rule> {
  const out: Record<string, Rule> = {};
  for (const part of parts) {
    for (const [column, rule] of Object.entries(part)) {
      if (column in out) throw new Error(`anon-copy plan: ${column} twice`);
      out[column] = rule;
    }
  }
  return out;
}

const copy = (columns: string) => as('copy', columns);
const remove = (columns: string) => as('null', columns);

/**
 * Catalogues shared by everybody: no person's text in them. The map tables
 * are public data — OpenStreetMap and the official addresses of the land —
 * and a street or a place may well carry a word that is also somebody's
 * name: read as names, they made the live copy refuse itself on 28 November
 * 2026 (streets 383, places 83, address ids 39, house ids 22, street names 19).
 * Anything typed by a person about a building stays outside this list.
 */
export const CATALOGUES = new Set([
  'songs',
  'public_talks',
  'map_houses',
  'map_places',
  'map_addresses',
  'map_streets',
  'map_roads',
]);

export const PLAN: Record<string, TablePlan> = {
  // ── not copied at all ────────────────────────────────────────────────
  /** Former values of everything, names included. */
  audit_logs: 'skip',
  /** Secrets. */
  refresh_sessions: 'skip',
  /** A code to sign in on another device: ten minutes of life, nothing to copy. */
  sign_in_codes: 'skip',
  /** Secret calendar links (7 November 2026). */
  calendar_feeds: 'skip',
  calendar_feed_retired: 'skip',
  /** What a person last saw on Home; rebuilt on the next visit. */
  agenda_seen: 'skip',
  /** Failures met in the app: technical, thirty days, of no use to a copy. */
  client_errors: 'skip',
  /** The server's 5xx by route and class: technical, thirty days. */
  server_errors_daily: 'skip',
  /**
   * What a migration kept so that its down can put things back (1937: event
   * titles before; 1943: the general-cleaning rows moved into events). Only
   * a rollback reads them; a copy has no use for them. Missing here, they
   * stopped the copy on production — found by the database test
   * test/db/anon-plan.db-spec.ts (28 November 2026).
   */
  special_events_title_1937: 'skip',
  cleaning_general_1943: 'skip',
  not_held_clearances: 'skip',
  not_held_alerts: 'skip',
  /** Addresses of real devices. */
  push_tokens: 'skip',
  push_receipts: 'skip',
  /** How a meeting ran: kept seven days, a view of people against the clock. */
  conduct_runs: 'skip',
  // The forecast's numbers (R-76): seconds by week, no names — but they are
  // of a congregation's meetings, and the copy needs none of them.
  conduct_averages: 'skip',
  /** The meeting while it runs: lives a day, of no use to a test. */
  conduct_live: 'skip',
  web_push_subscriptions: 'skip',
  /** Texts of notifications, with names. */
  notification_outbox: 'skip',
  /** Up to when somebody read them — nothing without the texts. */
  inbox_seen: 'skip',
  /** «Told about the assignment» marks — of no use to a test. */
  assignment_notices: 'skip',
  /** When a meeting's edits were said, and to whom — a copy starts afresh. */
  programme_notices: 'skip',
  /** The copy carries the name of the last migration instead. */
  migrations: 'skip',

  // ── people ───────────────────────────────────────────────────────────
  publishers: table(
    copy(`id congregation_id user_id service_group_id gender birth_date
      is_active appointment baptism_date ministry_start_date member_since pioneer_type
      pioneer_since pioneer_month_goal removal_reason removed_at restored_at created_at
      updated_at deleted_at capabilities status status_manually_overridden
      status_overridden_by_id status_overridden_at last_edited_by_id
      public_talk_numbers anonymized_at spiritual_status
      contacts_confirmed_at contacts_confirmed_by_user_id
      login_not_needed_reason login_not_needed_until
      member_since_checked_at unbaptized_since home_off_map`),
    { first_name: 'first', last_name: 'last', display_name: 'full' },
    remove('middle_name mobile_phone email address notes removed_note'),
    as('false', 'is_deaf is_blind is_imprisoned'),
  ),
  users: table(
    copy(`id congregation_id role is_active last_login_at created_at
      updated_at deleted_at ui_language can_view_private_data last_seen_at
      is_owner hide_presence client_platform client_kind client_os
      client_app_version client_seen_at invite_code_attempts push_state
      push_state_at reminder_ladder last_failed_login_at
      last_failed_login_reason display_label closed_on_departure_at`),
    { email: 'email', login_name: 'login' },
    remove(`password_hash reset_token_hash reset_token_expires_at
      invite_code_hash invite_code_expires_at stage_pin_hash`),
  ),
  visiting_speakers: table(
    copy(`id congregation_id external_congregation_id talk_numbers created_at
      updated_at deleted_at auto_created merged_into_id circuit_overseer`),
    { first_name: 'first', last_name: 'last', merge_record: 'merge' },
    remove('phone note'),
  ),
  // A merge's record holds the merged card as it was — personal data, kept
  // thirty days for «Разъединить». Never in a copy.
  publisher_merges: 'skip',
  publisher_distinct_pairs: copy(
    'congregation_id a_id b_id by_user_id created_at',
  ),
  visiting_speaker_distinct_pairs: copy(
    'id congregation_id speaker_a_id speaker_b_id created_by_user_id created_at',
  ),
  circuit_overseers: table(
    copy('id congregation_id created_at updated_at role is_primary deleted_at'),
    { first_name: 'first', last_name: 'last', wife_name: 'wife' },
  ),
  pioneer_school_helpers: table(
    copy('id congregation_id publisher_id created_at updated_at deleted_at'),
    {
      first_name: 'first',
      last_name: 'last',
      congregation_name: 'label:Собрание',
    },
  ),
  external_congregations: table(
    copy(`id congregation_id created_at updated_at deleted_at meeting_dow
      meeting_time`),
    { name: 'label:Собрание', city: 'label:Город' },
    remove('contact_name contact_phone note address map_url'),
  ),
  congregations: table(
    copy(`id country language timezone created_at updated_at deleted_at
      assignment_automation_enabled hours_log_from`),
    { name: 'label:Копия собрания' },
  ),
  responsibilities: copy(
    'id congregation_id type user_id assigned_by assigned_at',
  ),
  notification_preferences: copy(
    'id user_id category enabled created_at updated_at',
  ),

  // ── the programme and the rosters ────────────────────────────────────
  assignments: table(
    copy(`id congregation_id week_start_date event_type part_key part_order
      part_duration_min publisher_id assistant_publisher_id status created_at
      updated_at deleted_at public_talk_id changed_since_publish
      visiting_speaker_id special_talk talk_exchange_id lesson setting
      speaker_stays speaker_stays_for second_publisher_id`),
    {
      part_title: 'scrub',
      imported_title: 'scrub',
      part_text: 'scrub',
      speaker_name: 'full',
      speaker_congregation: 'label:Собрание',
    },
    remove('notes'),
  ),
  duties: table(
    copy(`id congregation_id week_start_date event_type duty_type slot_index
      publisher_id created_at updated_at sort_order`),
    { custom_label: 'label:Обязанность' },
    remove('notes'),
  ),
  duty_places: table(
    copy(`id congregation_id meeting_kind duty_type count sort_order
      capability created_at updated_at`),
    { custom_label: 'label:Место' },
    remove('notes'),
  ),
  // The cleaning instruction pictures: the platform's, no person in them,
  // and a test copy does not need them (cleaning R-10).
  guide_images: 'skip',
  cleaning_assignments: table(
    copy(`id congregation_id week_start_date slot_type
    service_group_id created_at updated_at windows thorough_planned_at
    done_at done_by_user_id`),
    // What ran out is typed by a person — it may name one (cleaning R-06).
    remove('shortage'),
  ),
  cart_locations: table(
    copy('id congregation_id kind is_active created_at updated_at deleted_at'),
    { name: 'label:Точка' },
    remove('address equipment_at'),
    copy('permit_until'),
  ),
  // What was said of the plan may name a guest: left out, it is filled in
  // again by the first change.
  cart_weeks: table(
    copy(`id congregation_id week_start_date status start_time
    end_time step_minutes created_by_id created_at updated_at published_at
    signup_until`),
    remove('told_plan plan_changed_at'),
  ),
  cart_days: copy(`id congregation_id week_id date location_id start_time
    end_time created_at`),
  cart_cancellations: table(
    copy(`id congregation_id day_id start_time end_time created_by_id
    created_at`),
    remove('reason'),
  ),
  cart_settings: table(copy('congregation_id updated_at'), remove('memo')),
  cart_assignments: table(
    copy(`id congregation_id day_id publisher_id start_time end_time
    created_by_id created_at updated_at`),
    { external_name: 'label:Гость' },
  ),
  cart_requests: table(
    copy(
      'id congregation_id day_id publisher_id start_time end_time created_at',
    ),
    remove('with_whom_note'),
  ),
  cart_request_partners: table(copy('request_id publisher_id')),
  field_service_meetings: table(
    copy(`id congregation_id week_start_date day_of_week start_time
      conductor_publisher_id created_at updated_at is_general
      service_group_id service_overseer_visit service_overseer_publisher_id
      service_overseer_assistant_id published_at cancelled_at moved_from_date
      territory_id deleted_at`),
    { address: 'label:Адрес', source_url: 'url' },
    // Free text, like the theme: a notice or the reason a meeting was called
    // off may name a brother's flat.
    remove('topic notice cancel_reason'),
  ),
  field_service_template_slots: table(
    copy(`id congregation_id position ordinal ordinals last_only day_of_week
      start_time service_group_id is_general conductor_rule created_at updated_at`),
    { address: 'label:Адрес' },
  ),
  /** A deleted meeting's day, time, place and group: no person in it. */
  field_service_removed_days: table(
    copy(`id congregation_id date start_time service_group_id is_general
      removed_at`),
    { address: 'label:Адрес' },
  ),
  /** Three timestamps per month: nothing about a person. */
  field_service_month_runs: table(
    copy(
      'congregation_id year month prepared_at reminded_at auto_published_at',
    ),
  ),
  /** Switches only: nothing about a person. */
  field_service_settings: table(
    copy(`congregation_id skip_assemblies co_visit_from_schedule auto_prepare
      prepare_lead auto_pick_conductors unpublished_policy updated_at`),
  ),
  field_service_month_themes: table(
    copy('id congregation_id year month created_at updated_at'),
    { theme: 'label:Тема месяца' },
  ),
  meeting_settings: table(
    copy(`id congregation_id effective_from midweek_dow midweek_time
      weekend_dow weekend_time microphone_slots created_at updated_at
      deleted_at`),
    { address: 'label:Адрес' },
  ),
  // A meeting moved for one week: the day and hour are no one's; the place
  // may be typed by hand, so it is labelled like every other address.
  meeting_moves: table(
    copy(`id congregation_id week_start_date event_type date time moved_by_id
      created_at updated_at`),
    { address: 'label:Адрес' },
  ),
  halls: table(
    copy('id congregation_id is_default created_at updated_at deleted_at'),
    {
      name: 'label:Зал',
      address: 'label:Адрес',
    },
  ),
  special_events: table(
    copy(`id congregation_id type date replaces_meeting created_at updated_at
      deleted_at end_date co_midweek_dow co_role
      co_accommodation_publisher_id time_end memorial_published_at
      co_published_at co_noticed_at co_wife_comes
      meeting_mode meeting_time aux_reduced_hours elsewhere
      cleaning_done_at cleaning_done_by_user_id
      parent_event_id replaces_kind translate_to cleaning_after`),
    // What ran out after a general cleaning, typed by a person (R-12).
    remove('cleaning_shortage'),
    // The congregations invited to a special meeting (special-events R-12):
    // names of real congregations, typed by a person.
    remove('invited_congregations'),
    {
      title: 'eventTitle',
      time: 'time',
      program_url: 'url',
      memorial_theme_url: 'url',
      memorial_theme: 'scrub',
      co_first_name: 'first',
      co_last_name: 'last',
      co_wife_name: 'wife',
      co_revert_data: 'revert',
      meeting_address: 'label:Адрес',
    },
    remove('address map_url note co_accommodation_address meeting_note'),
    // What was last told, the title and address in it; nothing to tell a copy.
    remove('told tell_changed_at'),
    as('false', 'tell_asked'),
  ),
  co_visit_items: table(
    copy(`id congregation_id special_event_id kind for_wife item_date
      start_time place_kind cart_location_id assignee_publisher_id sort_order
      created_at updated_at with_wife deleted_at`),
    { place_text: 'label:Место', assignee_text: 'label:Участник' },
    remove('note'),
  ),
  memorial_items: table(
    copy(`id congregation_id special_event_id section part_key sort_order
      publisher_id song_number duration_minutes created_at updated_at deleted_at`),
    { label: 'scrub', person_text: 'label:Участник' },
    remove('note'),
  ),
  talk_exchange: table(
    copy(`id congregation_id direction date status public_talk_id
      visiting_speaker_id hospitality_publisher_id publisher_id
      host_congregation_id linked_absence_id risk_ack_reason meeting_cancelled
      origin circuit_visit_id set_aside_by opening_song created_at updated_at deleted_at`),
    {
      speaker_name: 'full',
      speaker_congregation: 'label:Собрание',
      special_theme: 'scrub',
    },
    remove('note'),
  ),
  pioneer_schools: table(
    copy(`id congregation_id start_date end_date start_time end_time
      microphone_slots created_at updated_at deleted_at`),
    {
      title: 'label:Школа',
      hall_name: 'label:Зал',
      hall_address: 'label:Адрес',
    },
    remove('notes'),
  ),
  pioneer_school_days: copy(
    'id congregation_id school_id date start_time end_time',
  ),
  pioneer_school_duties: table(
    copy('id congregation_id day_id duty_type slot_index helper_id'),
    { custom_label: 'label:Обязанность' },
  ),

  // ── the body of elders: every text replaced whole ────────────────────
  elder_tasks: table(
    copy(`id congregation_id area assignee_publisher_id due_date status
      done_at done_by_id elders_meeting_id created_by_id created_at
      updated_at assignee_kind due_time kind kind_period deleted_at
      completion`),
    { title: 'label:Задача' },
    remove('details'),
  ),
  elder_task_assignees: copy('task_id publisher_id'),
  // Whom a task is for beyond named brothers, and who marked it done (R-12):
  // offices, groups and ids — no words.
  elder_task_recipients: copy(
    'id task_id kind responsibility_type service_group_id position',
  ),
  elder_task_marks: copy(
    'task_id recipient_key publisher_id by_user_id done_at',
  ),
  elder_task_calendar_log: copy('congregation_id kind period created_at'),
  elders_meetings: table(
    copy(`id congregation_id date start_time created_by_id created_at
      updated_at hall_id approved_at
      approved_by_id opening_prayer_publisher_id
      closing_prayer_publisher_id`),
    remove('note place_text'),
  ),
  local_needs_topics: table(
    copy(`id congregation_id speaker_publisher_id used_week created_by_id
      created_at updated_at deleted_at used_assignment_id planned_week duration_min`),
    { title: 'label:Тема' },
    remove('notes'),
  ),
  local_needs_uses: copy(`id congregation_id topic_id week_start_date
    assignment_id speaker_publisher_id duration_min created_at`),

  // ── the ministry and the reports ─────────────────────────────────────
  service_groups: table(
    copy(`id congregation_id overseer_publisher_id assistant_publisher_id
      created_at updated_at deleted_at`),
    { name: 'label:Группа' },
    remove('meeting_location notes'),
  ),
  /** Territories (11 November 2026): outlines and numbers are no person's. */
  territories: table(
    copy(`id congregation_id number locality kind category geometry last_completed_on
      worked_from archived_at created_at updated_at`),
    remove('note'),
  ),
  territory_shapes: copy(`id congregation_id territory_id geometry reason
    from_territory_ids edit_id detail created_by_user_id created_at`),
  territory_boundaries: copy(`id congregation_id geometry description
    valid_from created_by_user_id created_at s54_on`),
  /** «Попросить участок»: who asked and when, no reason, no text. */
  // The S-61 folder (17 November 2026): how it stands is copied; the
  // elders' answers to page 2 are not.
  co_visit_folders: table(
    copy(`id congregation_id special_event_id s62_sent_at s62_sent_by_user_id
      s62_checked_at s62_checked_by_user_id answers_erased_at handed_over_at
      handed_over_by_user_id files_deleted created_at updated_at`),
    remove('answers'),
  ),
  // What each person was told of a visit (18 November 2026): its lines carry
  // places and a shepherding call's family — not copied; the copy has no
  // phones to tell anyway.
  co_visit_told: 'skip',
  co_visit_folder_marks: copy(`id congregation_id special_event_id item_key
    state stamp marked_by_user_id marked_at`),
  territory_requests: copy(`id congregation_id publisher_id created_at
    closed_at closed_how closed_by_user_id`),
  territory_assignments: table(
    copy(`id congregation_id territory_id publisher_id for_group_id assigned_on
      due_on completed_on returned_on method extended imported
      created_by_user_id created_at updated_at link_created_at paper_wanted_at
      transferred deleted_at ended_month_only`),
    { holder_name: 'full', for_group_name: 'label:Группа' },
    // A working link must not reach a copy: the hash is dropped.
    remove('link_hash'),
  ),
  /** Addresses of householders who asked not to be called on. */
  territory_no_calls: 'skip',
  /**
   * Announcements read at the meetings (24 November 2026): the council's own
   * words among them, encrypted, and gone after 30 days anyway — not copied.
   */
  meeting_announcements: 'skip',
  /** «Not needed» marks of suggested announcements: no person, no copy needed. */
  announcement_dismissals: 'skip',
  /** A congregation's wording of its suggested announcements: settings, not people. */
  announcement_templates: 'skip',
  territory_settings: copy(
    'congregation_id verified_at verified_by_user_id map_built_at houses_built_at updated_at',
  ),
  /** Buildings from OpenStreetMap: public map data, no people. */
  map_houses: copy(
    'congregation_id osm_id lon lat area_m2 numbers home official floors official_id home_by_rule',
  ),
  /**
   * The keepers' word on a building, home or not (15 November 2026): about
   * the building only; who marked it is left out.
   */
  map_home_marks: table(
    copy('id congregation_id official_id lon lat home created_at updated_at'),
    remove('created_by'),
  ),
  /** Named places from OpenStreetMap (13 November 2026): public map data. */
  map_places: copy('congregation_id osm_id kind name lon lat'),
  /** A business territory's list: shops and offices, never people. */
  territory_businesses: copy(`id congregation_id territory_id osm_id name kind
    lon lat created_by_user_id created_at updated_at deleted_at`),
  /** Marks while a territory is out: only a state and a day. */
  territory_business_visits: copy(
    'id congregation_id business_id assignment_id state on_date',
  ),
  /** Official addresses of NRW (14 November 2026): public data, no people. */
  map_addresses: copy('congregation_id oid lon lat number street'),
  /** Named streets from OpenStreetMap (13 November 2026): public map data. */
  map_streets: copy(
    'congregation_id street_no name kind west south east north lines',
  ),
  /** Roads with no name between villages: public map data. */
  map_roads: copy('congregation_id road_no kind west south east north lines'),
  /** A territory divided between groups for a day: streets and houses. */
  /** The draft of re-cutting: borders and numbers, no person. */
  territory_recuts: copy(
    'id congregation_id measure classes metrics metrics_at walks created_at updated_at',
  ),
  territory_recut_proposals: copy(`id congregation_id recut_id kind
    territory_ids base lines suggested_lines keep numbers keep_id queue state
    approved_at lines_changed_at reopened_at applied_at hold_ids created_at updated_at
    deleted_at`),
  /** A remark is a person's own words: a numbered stand-in. */
  territory_recut_remarks: table(
    copy('id congregation_id proposal_id user_id ok created_at updated_at'),
    { text: 'label:Замечание' },
  ),
  territory_splits: copy(`id congregation_id territory_id assignment_id day
    parts left_out made_by_user_id created_at mode start deleted_at`),
  /** «Street walked» while a territory is out: houses and a time, no person. */
  territory_street_marks: copy(
    'id congregation_id assignment_id street_key homes marked_at',
  ),
  service_reports: table(
    copy(`id congregation_id publisher_id report_month served_this_month
      hours_reported bible_studies submitted_at submitted_by_id
      submitted_on_behalf_of created_at updated_at deleted_at last_edited_at
      last_edited_by_id`),
    remove('notes'),
  ),
  // A pioneer's own hours log: the minutes stay (they are what the report
  // sums), his note goes.
  service_log_entries: table(
    copy(`id congregation_id publisher_id user_id day minutes kind
      created_at updated_at`),
    remove('note'),
  ),
  // The conductors: their cards copied, a name written by hand replaced.
  pioneer_meetings: table(
    copy(`id congregation_id date time_start time_end conductor_publisher_id
      second_conductor_publisher_id created_by_id created_at updated_at
      deleted_at`),
    {
      place: 'label:Место',
      note: 'null',
      conductor_name: 'label:Проводящий',
      second_conductor_name: 'label:Проводящий',
    },
  ),
  pioneer_spells: table(
    copy(`id congregation_id publisher_id pioneer_type start_month end_month
      no_quota_decided_on no_quota_ended_on created_by created_at updated_at
      deleted_at`),
    remove('note'),
  ),
  aux_pioneer_applications: table(
    copy(`id congregation_id publisher_id months until_cancelled
      reduced_months status source created_by paper_date approved_at
      period_ids created_at updated_at`),
  ),
  aux_pioneer_application_seats: table(
    copy(`id congregation_id application_id seat open_reason opened_at
      opened_by approved_by approved_at reminded_at`),
    { approver_name: 'full' },
  ),
  auxiliary_pioneers: table(
    copy(`id congregation_id publisher_id start_month end_month
      until_cancelled created_by created_at updated_at deleted_at reduced_months`),
    remove('note'),
  ),
  absences: table(
    copy(`id congregation_id publisher_id start_date end_date created_by_id
      created_at updated_at deleted_at pioneer_school_duty_id
      talk_exchange_id special_event_id`),
    remove('note'),
  ),
  meeting_attendance: table(
    copy(`id congregation_id date event_type count online_count not_held
      not_held_reason recorded_by created_at updated_at`),
    remove('note'),
  ),
  report_month_closures: copy(
    'id congregation_id report_month closed_by_id closed_at',
  ),
  /** Figures and card ids only — the entity keeps names out on purpose. */
  report_snapshots: copy(`id congregation_id kind period confirmed sent_on
    figures members appointments saved_by_id created_at updated_at`),
  reminder_log: copy('id congregation_id kind key sent_at'),

  // ── catalogues ───────────────────────────────────────────────────────
  songs: copy('id number title is_active duration_sec created_at updated_at'),
  public_talks: table(
    copy(`id number title is_active created_at updated_at retired_from
      retired_until`),
    remove('retired_reason'),
  ),
};

/** An event's title as its type says it; anything else is «Событие». */
export const EVENT_TITLES: Record<string, string> = {
  circuit_overseer_visit: 'Визит районного старейшины',
  branch_representative_visit: 'Визит представителя филиала',
  circuit_assembly: 'Районный конгресс',
  general_cleaning: 'Генеральная уборка',
  regional_convention: 'Региональный конгресс',
  memorial: 'Вечеря воспоминания',
  special_talk: 'Специальная речь',
  special_event: 'Особое событие',
  party: 'Встреча собрания',
};

export interface SchemaColumn {
  table: string;
  column: string;
  nullable: boolean;
}

/**
 * Where the plan and a database disagree — in words, one per line. Empty
 * means every field has a decision and every decision has a field.
 */
export function planProblems(
  schema: SchemaColumn[],
  plan: Record<string, TablePlan> = PLAN,
): string[] {
  const problems: string[] = [];
  const inDb = new Map<string, Map<string, boolean>>();
  for (const c of schema) {
    let t = inDb.get(c.table);
    if (!t) inDb.set(c.table, (t = new Map<string, boolean>()));
    t.set(c.column, c.nullable);
  }
  for (const [table, columns] of inDb) {
    const tablePlan = plan[table];
    if (tablePlan === undefined) {
      problems.push(`table ${table}: no decision in the plan`);
      continue;
    }
    if (tablePlan === 'skip') continue;
    for (const [column, nullable] of columns) {
      const rule = tablePlan[column];
      if (rule === undefined) {
        problems.push(`${table}.${column}: no decision in the plan`);
      } else if (rule === 'null' && !nullable) {
        problems.push(`${table}.${column}: cannot be emptied, it is required`);
      }
    }
    for (const column of Object.keys(tablePlan)) {
      if (!columns.has(column)) {
        problems.push(`${table}.${column}: in the plan, not in the database`);
      }
    }
  }
  for (const table of Object.keys(plan)) {
    if (!inDb.has(table)) {
      problems.push(`table ${table}: in the plan, not in the database`);
    }
  }
  return problems.sort();
}
