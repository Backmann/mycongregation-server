import { clockStub } from '../common/testing/clock-stub';
// The tasks service now names the reminder service, which reaches the push
// service and the Expo SDK — ESM, and Jest's default transform does not touch
// node_modules. The same stand-in the scheduled-jobs spec uses.
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken() {
      return true;
    }
    chunkPushNotifications(messages: unknown[]) {
      return [messages];
    }
    sendPushNotificationsAsync() {
      return Promise.resolve([]);
    }
    getPushNotificationReceiptsAsync() {
      return Promise.resolve({});
    }
  },
}));

import { TaskAddresseesService } from './task-addressees.service';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { TasksService } from './tasks.service';

/**
 * The membership is READ, never stored — replace the secretary and a task
 * addressed to the committee moves with the office.
 */
describe('TaskAddresseesService', () => {
  const build = (over: Record<string, unknown> = {}) => {
    const responsibilities = {
      find: jest.fn(async () => []),
      ...(over.responsibilities as object),
    };
    const publishers = {
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => null),
      ...(over.publishers as object),
    };
    const tasks = {
      findOne: jest.fn(async () => null),
      ...(over.tasks as object),
    };
    return {
      service: new TaskAddresseesService(
        responsibilities as never,
        publishers as never,
        tasks as never,
      ),
      responsibilities,
      publishers,
      tasks,
    };
  };

  it('reads the committee from current responsibilities, not from stored names', async () => {
    const { service, responsibilities, publishers } = build({
      responsibilities: {
        find: jest.fn(async () => [
          { userId: 'u-coord', type: ResponsibilityType.BODY_COORDINATOR },
          { userId: 'u-sec', type: ResponsibilityType.SECRETARY },
          { userId: 'u-serv', type: ResponsibilityType.SERVICE_OVERSEER },
        ]),
      },
      publishers: {
        find: jest.fn(async () => [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }]),
      },
    });

    const members = await service.membersOf({
      congregationId: 'c1',
      assigneeKind: 'service_committee',
    } as never);

    expect(members).toHaveLength(3);
    expect(responsibilities.find).toHaveBeenCalled();
    expect(publishers.find).toHaveBeenCalled();
  });

  it('reminds whoever is secretary now about «save what was sent»', async () => {
    // The task names the secretary of 1 September; should the office change
    // hands in October, the new one is the one to hear about it.
    const { service } = build({
      responsibilities: {
        find: jest.fn(async () => [
          { userId: 'u-new', type: ResponsibilityType.SECRETARY },
        ]),
      },
      publishers: {
        find: jest.fn(async () => [{ id: 'p-new', userId: 'u-new' }]),
      },
    });

    const out = await service.remindees({
      congregationId: 'c1',
      kind: 'annual_report_sent',
      assigneeKind: 'people',
      assignees: [{ id: 'p-old' }],
    } as never);

    expect(out.map((p) => p.id)).toEqual(['p-new']);
  });

  it('takes the named brothers as they are when the task names them', async () => {
    const { service, responsibilities } = build();

    const members = await service.membersOf({
      congregationId: 'c1',
      assigneeKind: 'people',
      assignees: [{ id: 'p9' }],
    } as never);

    expect(members).toEqual([{ id: 'p9' }]);
    // No lookup at all: names mean names.
    expect(responsibilities.find).not.toHaveBeenCalled();
  });

  it('bars the secretary from auditing the accounts', async () => {
    const { service } = build({
      publishers: {
        findOne: jest.fn(async () => ({ id: 'p1', userId: 'u1' })),
      },
      responsibilities: {
        find: jest.fn(async () => [{ type: ResponsibilityType.SECRETARY }]),
      },
    });

    expect(await service.auditObjection('c1', 'p1')).toBe('isSecretary');
  });

  it('bars the brother who keeps the accounts', async () => {
    const { service } = build({
      publishers: {
        findOne: jest.fn(async () => ({ id: 'p1', userId: 'u1' })),
      },
      responsibilities: {
        find: jest.fn(async () => [
          { type: ResponsibilityType.ACCOUNTS_SERVANT },
        ]),
      },
    });

    expect(await service.auditObjection('c1', 'p1')).toBe('keepsAccounts');
  });

  it('cautions — but does not bar — the brother who did the previous one', async () => {
    // Sometimes there is nobody else to ask, so this is advice and the body
    // decides. One previous check, not two: the rule speaks of consecutive.
    const { service } = build({
      publishers: {
        findOne: jest.fn(async () => ({ id: 'p1', userId: 'u1' })),
      },
      tasks: {
        findOne: jest.fn(async () => ({ assignees: [{ id: 'p1' }] })),
      },
    });

    expect(await service.auditObjection('c1', 'p1')).toBe('didPrevious');
  });

  it('says nothing about a brother with no objection to him', async () => {
    const { service } = build({
      publishers: {
        findOne: jest.fn(async () => ({ id: 'p2', userId: 'u2' })),
      },
      tasks: { findOne: jest.fn(async () => ({ assignees: [{ id: 'p1' }] })) },
    });

    expect(await service.auditObjection('c1', 'p2')).toBeNull();
  });
});

/**
 * Each recipient marks its own (R-12): a recipient that has said «Сделано»
 * is not woken up about it again; the others still are.
 */
describe('TaskAddresseesService.remindees — each its own', () => {
  const people = [
    { id: 'p1', userId: 'u1' },
    { id: 'p2', userId: 'u2' },
  ];
  const build = (completion: 'any' | 'each') => {
    const marks = {
      find: jest.fn(async () => [{ taskId: 't1', recipientKey: 'p:p1' }]),
    };
    const service = new TaskAddresseesService(
      { find: jest.fn(async () => []) } as never,
      { find: jest.fn(async () => []) } as never,
      { manager: { getRepository: () => marks } } as never,
    );
    // No rows: the two named brothers are the two recipients.
    (
      service as unknown as { rowsOf: () => Promise<Map<string, unknown>> }
    ).rowsOf = async () => new Map();
    const task = {
      id: 't1',
      congregationId: 'c1',
      assigneeKind: 'people',
      assignees: people,
      completion,
      kind: null,
    };
    return { service, task };
  };

  it('leaves out a recipient that has marked its part', async () => {
    const { service, task } = build('each');
    const who = await service.remindees(task as never);
    expect(who.map((p) => p.id)).toEqual(['p2']);
  });

  it('one is enough: everybody on it, as before', async () => {
    const { service, task } = build('any');
    const who = await service.remindees(task as never);
    expect(who.map((p) => p.id)).toEqual(['p1', 'p2']);
  });
});

/**
 * The list resolves whom each task reaches, so the screen never has to know
 * the rule and «мои» can be worked out without a lookup per card.
 */
describe('TasksService.myTasks', () => {
  it('finds tasks reaching me through a body, not only by name', async () => {
    const rows = [
      { id: 't1', assigneeKind: 'body_of_elders', assignees: [] },
      { id: 't2', assigneeKind: 'people', assignees: [{ id: 'p-other' }] },
      { id: 't3', assigneeKind: 'people', assignees: [{ id: 'p-me' }] },
    ];
    const service = new TasksService(
      { find: async () => rows } as never,
      {} as never,
      {} as never,
      // The real resolver: the body is everybody appointed an elder.
      new TaskAddresseesService(
        { find: async () => [] } as never,
        { find: async () => [{ id: 'p-me' }] } as never,
        {} as never,
      ),
      { announceAssignment: async () => undefined } as never,
      {} as never,
      clockStub(),
    );

    const mine = await service.myTasks('c1', 'p-me');

    // t1 through the body, t3 by name; t2 belongs to somebody else.
    expect(mine.map((t) => t.id).sort()).toEqual(['t1', 't3']);
  });
});
