import { NotFoundException } from '@nestjs/common';
import { FieldServiceMeetingsService } from './field-service-meetings.service';
import { clockStub } from '../common/testing/clock-stub';

// expo-server-sdk (pulled in via the push service) is ESM-only and breaks
// under Jest — mock the module before the service import resolves it.
jest.mock('../push-notifications/push-notifications.service', () => ({
  PushNotificationsService: class PushNotificationsServiceMock {},
}));

const pubRepoMock = { findOne: jest.fn().mockResolvedValue(null) } as any;
const pushMock = { sendToUsers: jest.fn().mockResolvedValue(undefined) } as any;
// Sending now goes through the notifications gateway, which decides the hour
// and whether the thing was already said; the service only hands it over.
const notifyMock = { notify: jest.fn().mockResolvedValue(undefined) } as any;
const makeNotify = () =>
  ({ notify: jest.fn().mockResolvedValue(undefined) }) as any;
// The journal is wired in but not the subject of these tests; a stub keeps
// them about the behaviour they were written for.
const auditMock = {
  logCreate: jest.fn(),
  logUpdate: jest.fn(),
  logEvent: jest.fn(),
} as any;

/** Minimal chainable query-builder mock. */
function makeQb(result: unknown[]) {
  const qb: Record<string, jest.Mock> = {};
  for (const m of ['where', 'andWhere', 'orderBy', 'addOrderBy']) {
    qb[m] = jest.fn(() => qb);
  }
  qb.getMany = jest.fn(async () => result);
  return qb;
}

const CONG = '11111111-1111-1111-1111-111111111111';
// Groups are looked up only when a meeting names one.
const groupsRepoMock = { findOne: jest.fn().mockResolvedValue(null) } as any;
const respRepoMock = { count: jest.fn().mockResolvedValue(0) } as any;

// The meetings below are in May–July 2026. A meeting already held can no
// longer be changed (9 October 2026), so these tests are pinned to a day
// before all of them: they are about pushes and the journal, not the past.
let nowSpy: jest.SpyInstance;
beforeEach(() => {
  nowSpy = jest
    .spyOn(Date, 'now')
    .mockReturnValue(Date.parse('2026-05-01T08:00:00Z'));
});
afterEach(() => nowSpy.mockRestore());

describe('FieldServiceMeetingsService', () => {
  it('list() scopes by congregation, filters by week, orders by day then time', async () => {
    const qb = makeQb([{ id: 'm1' }]);
    const repo = { createQueryBuilder: jest.fn(() => qb) } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    const out = await svc.list(CONG, { weekStart: '2026-05-18' });

    expect(repo.createQueryBuilder).toHaveBeenCalledWith('m');
    expect(qb.where).toHaveBeenCalledWith(
      'm.congregationId = :congregationId',
      {
        congregationId: CONG,
      },
    );
    expect(qb.andWhere).toHaveBeenCalledWith('m.weekStartDate = :weekStart', {
      weekStart: '2026-05-18',
    });
    expect(qb.addOrderBy).toHaveBeenCalledWith('m.dayOfWeek', 'ASC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('m.startTime', 'ASC');
    expect(out).toEqual([{ id: 'm1' }]);
  });

  it('list() asks for the last year, not a week, when weekStart is absent', async () => {
    const qb = makeQb([]);
    const repo = { createQueryBuilder: jest.fn(() => qb) } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.list(CONG, {});

    // The conditions that always stand: the announced schedule only, no
    // cancelled meeting for an app that did not ask for one — and, with no
    // week named, the year behind today (October 2026).
    expect(qb.andWhere).toHaveBeenCalledTimes(3);
    expect(qb.andWhere).toHaveBeenCalledWith('m.publishedAt IS NOT NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('m.cancelledAt IS NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('m.weekStartDate >= :since', {
      since: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  it('list() includes the drafts only when the caller asked for them', async () => {
    const qb = makeQb([]);
    const repo = { createQueryBuilder: jest.fn(() => qb) } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.list(CONG, {}, true);

    expect(qb.andWhere).not.toHaveBeenCalledWith('m.publishedAt IS NOT NULL');
  });

  it('create() defaults optional fields to null and stamps the tenant id', async () => {
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      create: jest.fn((v: unknown) => v),
      save: jest.fn(async (v: Record<string, unknown>) => ({
        ...v,
        id: 'new',
      })),
    } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    const out = await svc.create(CONG, {
      weekStartDate: '2026-05-18',
      dayOfWeek: 2,
      startTime: '10:00',
      address: 'City park, main gate',
    } as any);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        congregationId: CONG,
        conductorPublisherId: null,
        topic: null,
        sourceUrl: null,
      }),
    );
    expect(out.id).toBe('new');
  });

  it('update() throws NotFound when the row is missing for this tenant', async () => {
    const repo = { findOne: jest.fn(async () => null) } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await expect(
      svc.update(CONG, 'missing', { startTime: '11:00' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: 'missing', congregationId: CONG },
    });
  });

  it('update() applies only the provided fields and can clear topic', async () => {
    const row = {
      id: 'm1',
      weekStartDate: '2026-05-18',
      dayOfWeek: 2,
      startTime: '10:00',
      address: 'A',
      topic: 'old',
    } as any;
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => row),
      save: jest.fn(async (v: unknown) => v),
    } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    const out = await svc.update(CONG, 'm1', {
      startTime: '11:30',
      topic: null,
    } as any);

    expect(out.startTime).toBe('11:30');
    expect(out.topic).toBeNull();
    expect(out.address).toBe('A');
  });

  it('remove() throws NotFound when the row is missing for this tenant', async () => {
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => null),
      delete: jest.fn(),
      softDelete: jest.fn(),
    } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepoMock,
      pushMock,
      notifyMock,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await expect(svc.remove(CONG, 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: 'missing', congregationId: CONG },
    });
    expect(repo.softDelete).not.toHaveBeenCalled();
  });
});

describe('FieldServiceMeetingsService conductor pushes', () => {
  const meetingRow = {
    id: 'm1',
    congregationId: CONG,
    weekStartDate: '2026-07-06',
    dayOfWeek: 6,
    startTime: '10:30',
    address: 'Ostenallee 12, Hamm',
    conductorPublisherId: null as string | null,
    topic: null,
    sourceUrl: null,
    isGeneral: false,
  };

  function makePubRepo() {
    return {
      findOne: jest.fn(async () => ({
        id: 'p1',
        userId: 'u1',
        user: { uiLanguage: 'ru' },
        isActive: true,
        capabilities: { fs_meeting_conductor: true },
      })),
      // By id — those assigned; without — the audience, nobody here.
      find: jest.fn(async ({ where }: any) =>
        where.id ? [{ id: 'p1', userId: 'u1' }] : [],
      ),
    } as any;
  }
  function makePush() {
    return { sendToUsers: jest.fn().mockResolvedValue(undefined) } as any;
  }

  it('notifies the conductor when assigned on create', async () => {
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      create: jest.fn((x: unknown) => x),
      save: jest.fn(async (x: any) => ({ ...meetingRow, ...x })),
    } as any;
    const pubRepo = makePubRepo();
    const push = makePush();
    const notify = makeNotify();
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepo,
      push,
      notify,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.create(CONG, {
      weekStartDate: '2026-07-06',
      dayOfWeek: 6,
      startTime: '10:30',
      address: 'Ostenallee 12, Hamm',
      conductorPublisherId: 'p1',
    } as any);

    expect(notify.notify).toHaveBeenCalledTimes(1);
    const { tenantId: tenant, userIds, body } = notify.notify.mock.calls[0][0];
    expect(tenant).toBe(CONG);
    expect(userIds).toEqual(['u1']);
    expect(body).toContain('11.07.2026');
    expect(body).toContain('10:30');
  });

  it('records a conductor swap so the journal can name both sides', async () => {
    // The question this answers later is "who took Peter off Thursday's
    // meeting and who did they put on instead".
    const existing = {
      ...meetingRow,
      id: 'm9',
      conductorPublisherId: 'was-1',
      address: 'Старый адрес',
    };
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      findOne: jest.fn().mockResolvedValue({ ...existing }),
      save: jest.fn(async (x: any) => x),
    } as any;
    const audit = {
      logCreate: jest.fn(),
      logUpdate: jest.fn(),
      logEvent: jest.fn(),
    } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      makePubRepo(),
      makePush(),
      makeNotify(),
      audit,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.update(CONG, 'm9', {
      conductorPublisherId: 'now-2',
      address: 'Новый адрес',
      notifyConductor: false,
    } as any);

    expect(audit.logUpdate).toHaveBeenCalledTimes(1);
    const call = audit.logUpdate.mock.calls[0][0];
    expect(call.entityType).toBe('field_service_meeting');
    // The snapshot must predate the mutation, or both sides read the same.
    expect(call.before.conductorPublisherId).toBe('was-1');
    expect(call.after.conductorPublisherId).toBe('now-2');
    expect(call.before.address).toBe('Старый адрес');
    expect(call.after.address).toBe('Новый адрес');
  });

  it('records a deletion with enough to recognise which meeting went', async () => {
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      findOne: jest.fn().mockResolvedValue({ ...meetingRow, id: 'm9' }),
      delete: jest.fn().mockResolvedValue({}),
      softDelete: jest.fn().mockResolvedValue({}),
    } as any;
    const audit = {
      logCreate: jest.fn(),
      logUpdate: jest.fn(),
      logEvent: jest.fn(),
    } as any;
    const svc = new FieldServiceMeetingsService(
      repo,
      makePubRepo(),
      makePush(),
      makeNotify(),
      audit,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.remove(CONG, 'm9');

    const call = audit.logEvent.mock.calls[0][0];
    expect(call.action).toBe('DELETE');
    // The row is gone, so the entry itself has to carry the identifying facts.
    expect(call.detail.address).toBeDefined();
    expect(call.detail.weekStartDate).toBeDefined();
  });

  it('stays silent when notifyConductor=false', async () => {
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      create: jest.fn((x: unknown) => x),
      save: jest.fn(async (x: any) => ({ ...meetingRow, ...x })),
    } as any;
    const push = makePush();
    const notify = makeNotify();
    const svc = new FieldServiceMeetingsService(
      repo,
      makePubRepo(),
      push,
      notify,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.create(CONG, {
      weekStartDate: '2026-07-06',
      dayOfWeek: 6,
      startTime: '10:30',
      address: 'A',
      conductorPublisherId: 'p1',
      notifyConductor: false,
    } as any);

    expect(notify.notify).not.toHaveBeenCalled();
  });

  it('notifies both the old and the new conductor on change', async () => {
    const existing = { ...meetingRow, conductorPublisherId: 'p-old' };
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => existing),
      save: jest.fn(async (x: any) => x),
    } as any;
    const pubRepo = {
      findOne: jest.fn(async ({ where }: any) => ({
        id: where.id,
        userId: `u-${where.id}`,
        user: { uiLanguage: 'ru' },
        isActive: true,
        capabilities: { fs_meeting_conductor: true },
      })),
    } as any;
    const push = makePush();
    const notify = makeNotify();
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepo,
      push,
      notify,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.update(CONG, 'm1', { conductorPublisherId: 'p-new' } as any);

    expect(notify.notify).toHaveBeenCalledTimes(2);
    const targets = notify.notify.mock.calls.map((c: any[]) => c[0].userIds[0]);
    expect(targets).toEqual(['u-p-old', 'u-p-new']);
  });

  it('notifies the conductor when the meeting is removed', async () => {
    const existing = { ...meetingRow, conductorPublisherId: 'p1' };
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      findOne: jest.fn(async () => existing),
      delete: jest.fn(async () => ({ affected: 1 })),
      softDelete: jest.fn(async () => ({ affected: 1 })),
    } as any;
    const push = makePush();
    const notify = makeNotify();
    const svc = new FieldServiceMeetingsService(
      repo,
      makePubRepo(),
      push,
      notify,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.remove(CONG, 'm1');

    expect(repo.softDelete).toHaveBeenCalled();
    expect(notify.notify).toHaveBeenCalledTimes(1);
  });

  it('skips the push silently when the publisher has no login', async () => {
    const repo = {
      // What stands on the same day (conflict check, 16 October 2026).
      find: jest.fn(async () => []),
      create: jest.fn((x: unknown) => x),
      save: jest.fn(async (x: any) => ({ ...meetingRow, ...x })),
    } as any;
    const pubRepo = {
      findOne: jest.fn(async () => ({
        id: 'p1',
        userId: null,
        user: null,
        isActive: true,
        capabilities: { fs_meeting_conductor: true },
      })),
    } as any;
    const push = makePush();
    const notify = makeNotify();
    const svc = new FieldServiceMeetingsService(
      repo,
      pubRepo,
      push,
      notify,
      auditMock,
      clockStub(),
      groupsRepoMock,
      respRepoMock,
    );

    await svc.create(CONG, {
      weekStartDate: '2026-07-06',
      dayOfWeek: 6,
      startTime: '10:30',
      address: 'A',
      conductorPublisherId: 'p1',
    } as any);

    expect(notify.notify).not.toHaveBeenCalled();
  });
});
