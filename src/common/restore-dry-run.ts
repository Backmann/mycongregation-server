/**
 * «Вернуть» from the journal asks first whether a restore would work, and
 * asks it of the restore itself (3 December 2026, undo R-03): each restore
 * runs its own checks — rights, the row still deleted, nothing put in its
 * place since — and, asked dry, stops right before its first write by
 * throwing this. A separate «can it?» would drift from the real one, and a
 * button would again say «no» after it was pressed.
 */
export class RestoreDryRun extends Error {
  constructor() {
    super('restore would go ahead');
  }
}

export interface RestoreOptions {
  /** Run every check, write nothing (throws RestoreDryRun at the write). */
  dryRun?: boolean;
}

/** Called by a restore right before its first write. */
export function stopIfDryRun(opts?: RestoreOptions): void {
  if (opts?.dryRun) throw new RestoreDryRun();
}
