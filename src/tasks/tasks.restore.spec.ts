import { ConflictException } from '@nestjs/common';
// The tasks service reaches the Expo SDK (ESM) through its reminders: the
// same stand-in the other task specs use.
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken() {
      return true;
    }
  },
}));
import { TasksService } from './tasks.service';

/**
 * «Отменить» for a task the app raised (undo stage 1, 2 December 2026): if
 * the app raises the same turn between the restore's check and its write,
 * the living-rows index refuses the write — and the person hears the same
 * refusal as when the check catches it, not a server failure.
 */
describe('TasksService.restoreTask — a turn raised again in between', () => {
  const build = (writeFails: { code: string } | null) => {
    const qb = {
      update: () => qb,
      set: () => qb,
      where: () => qb,
      execute: async () => {
        if (writeFails) throw writeFails;
        return { affected: 1 };
      },
    };
    const assignees = {
      select: () => assignees,
      from: () => assignees,
      where: () => assignees,
      getRawMany: async () => [],
    };
    return new TasksService(
      {
        findOne: async () => ({
          id: 't1',
          congregationId: 'c1',
          kind: 'possible_duplicate',
          kindPeriod: 'p',
          deletedAt: new Date(),
          assignees: [],
        }),
        count: async () => 0,
        createQueryBuilder: () => qb,
        manager: { createQueryBuilder: () => assignees },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { logEvent: async () => undefined } as never,
      {} as never,
    );
  };

  it('a unique violation on the write is the same refusal', async () => {
    const err = await build({ code: '23505' })
      .restoreTask('c1', 't1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'TASK_RAISED_AGAIN',
    });
  });

  it('any other failure is not dressed up as one', async () => {
    const err = await build({ code: '57014' })
      .restoreTask('c1', 't1')
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(ConflictException);
  });
});
