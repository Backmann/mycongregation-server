/**
 * Deleted rows «Вернуть» brings back from the journal (3 December 2026, undo
 * R-03, the eleven kinds whose loss cannot be typed again): the journal's
 * entity type → the table that keeps the deleted row. The journal reads
 * only this (no feature service), and offers the button when the entry is
 * the last of its row and the row is still kept; whether the restore would
 * work is then asked of the restore itself (audit-revert).
 *
 * A kind joins with one line here and one in audit-revert's RESTORERS.
 */
export const JOURNAL_RESTORABLE: Readonly<Record<string, string>> = {
  elder_task: 'elder_tasks',
  meeting_announcement: 'meeting_announcements',
  special_event: 'special_events',
  service_report: 'service_reports',
  talk_exchange: 'talk_exchange',
  visiting_speaker: 'visiting_speakers',
  external_congregation: 'external_congregations',
  service_group: 'service_groups',
  absence: 'absences',
  co_visit_item: 'co_visit_items',
  pioneer_meeting: 'pioneer_meetings',
};
