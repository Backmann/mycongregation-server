import type { AuditLogService } from '../audit-log/audit-log.service';
import type { Assignment } from '../entities/assignment.entity';

/**
 * How a line of the programme looks in the journal: whoever stands on it and
 * what he gives. Every place that changes a line says so by these fields
 * (R-05, 28 December 2026).
 */
export function slotSnapshot(row: Assignment): Record<string, unknown> {
  return {
    publisherId: row.publisherId ?? null,
    speakerName: row.speakerName ?? null,
    speakerCongregation: row.speakerCongregation ?? null,
    visitingSpeakerId: row.visitingSpeakerId ?? null,
    publicTalkId: row.publicTalkId ?? null,
    partTitle: row.partTitle ?? null,
    specialTalk: row.specialTalk ?? false,
  };
}

export const SLOT_FIELDS = [
  'publisherId',
  'speakerName',
  'speakerCongregation',
  'visitingSpeakerId',
  'publicTalkId',
  'partTitle',
  'specialTalk',
];

/** What a reader sees of it; the card behind a name is bookkeeping. */
const SEEN_FIELDS = SLOT_FIELDS.filter((f) => f !== 'visitingSpeakerId');

/**
 * A line the app changed because of something else: the prayer that follows
 * the chairman, the talk put in from the coordinator's journal, the overseer
 * in the week of his visit. Marked «computed», so it never reads as the
 * choice of whoever did that something else. Nothing seen changed — no line.
 */
export async function logSlotFollowed(
  auditLog: AuditLogService | undefined,
  before: Record<string, unknown>,
  row: Assignment,
): Promise<void> {
  const after = slotSnapshot(row);
  await auditLog?.logUpdate({
    tenantId: row.congregationId,
    entityType: 'assignment',
    entityId: row.id,
    subjectId: row.publisherId ?? (before.publisherId as string | null) ?? null,
    before,
    after,
    fields: SEEN_FIELDS,
    computed: true,
  });
}
