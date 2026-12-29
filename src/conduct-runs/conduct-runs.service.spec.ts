import { addDaysISO } from '../common/week-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  ConductRunsService,
  CONDUCT_RUN_KEEP_DAYS,
} from './conduct-runs.service';
import { UserRole } from '../common/enums/user-role.enum';

/**
 * How a meeting ran — kept through the 4th day after it, for the chairman of that week
 * and the appointed brothers (Lionel, 14 and 15 October 2026).
 */
const TENANT = 'cong-1';
const WEEK = '2026-10-12'; // a Monday
const CHAIR_USER = 'user-chair';
const CHAIR_PUB = 'pub-chair';

const user = (role: UserRole, id = 'user-x') =>
  ({
    id,
    role,
    congregationId: TENANT,
    email: null,
    uiLanguage: 'ru',
  }) as never;

const dto = {
  weekStartDate: WEEK,
  segments: [
    {
      key: 'bible_reading',
      assignmentId: null,
      publisherIds: ['p1'],
      plannedSec: 240,
      actualSec: 252,
      counselSec: 60,
    },
  ],
  totalSec: 6300,
  plannedSec: 6300,
};

const KEEPER_USER = 'user-keeper';
const KEEPER_PUB = 'pub-keeper';
const ADVISER_USER = 'user-adviser'; // the brother who gives counsel
const LMO_USER = 'user-lmo'; // the Life and Ministry overseer

/** A query builder whose update touches `affected` rows. */
function wipe(affected: number) {
  const qb = {
    update: () => qb,
    set: () => qb,
    where: () => qb,
    andWhere: () => qb,
    execute: async () => ({ affected }),
  };
  return qb;
}

function build(
  opts: {
    chair?: string | null;
    keeper?: string | null;
    stored?: Record<string, unknown> | null;
    over?: boolean;
    before?: boolean;
    noDay?: boolean;
    /** The run ended before the meeting's hour. */
    tryOut?: boolean;
  } = {},
) {
  const chair = opts.chair === undefined ? CHAIR_PUB : opts.chair;
  const runs = {
    findOne: jest.fn().mockResolvedValue(opts.stored ?? null),
    create: jest.fn((x: unknown) => ({ ...(x as object) })),
    save: jest.fn(async (x: Record<string, unknown>) => ({ id: 'r1', ...x })),
    delete: jest.fn().mockResolvedValue({ affected: 3 }),
    find: jest.fn().mockResolvedValue([]),
    // A wipe keeps the rows for «Отменить» (undo stage 2): an update.
    createQueryBuilder: jest.fn(() => wipe(3)),
  };
  const assignments = {
    findOne: jest.fn().mockResolvedValue(chair ? { publisherId: chair } : null),
  };
  const publishers = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      where.id === CHAIR_PUB
        ? { id: CHAIR_PUB, userId: CHAIR_USER }
        : where.id === KEEPER_PUB
          ? { id: KEEPER_PUB, userId: KEEPER_USER }
          : null,
    ),
    // Responsibilities: who oversees how the meeting runs.
    manager: {
      count: jest.fn(
        async (_e: unknown, { where }: { where: { userId: string } }) =>
          where.userId === ADVISER_USER || where.userId === LMO_USER ? 1 : 0,
      ),
    },
  };
  const duties = {
    findOne: jest
      .fn()
      .mockResolvedValue(opts.keeper ? { publisherId: opts.keeper } : null),
  };
  const averages = {
    record: jest.fn(async () => undefined),
    forget: jest.fn(async () => undefined),
    seal: jest.fn(async () => undefined),
  };
  return {
    service: new ConductRunsService(
      runs as never,
      assignments as never,
      publishers as never,
      duties as never,
      {
        isOver: jest.fn(async () => opts.over === true),
        isBefore: jest.fn(async () => opts.before === true),
        endedBeforeStart: jest.fn(async () => opts.tryOut === true),
        // The Wednesday of the week, as the week rules would say.
        meetingDate: jest.fn(async (_c: string, week: string) =>
          opts.noDay ? null : addDaysISO(week, 2),
        ),
      } as never,
      {
        delete: jest.fn(async () => ({ affected: 0 })),
        findOne: jest.fn(async () => null),
        createQueryBuilder: jest.fn(() => wipe(0)),
      } as never,
      {
        todayFor: jest.fn(async () => '2026-10-21'),
        timezoneOf: jest.fn(async () => 'Europe/Berlin'),
      } as never,
      averages as never,
    ),
    runs,
    averages,
  };
}

describe('saving how the meeting ran', () => {
  it('the timekeeper of that week saves it too — his device ends the meeting', async () => {
    const { service, runs } = build({ keeper: KEEPER_PUB });
    await service.save(user(UserRole.PUBLISHER, KEEPER_USER), dto as never);
    expect(runs.save).toHaveBeenCalled();
  });

  it('a publisher who is neither chairman nor timekeeper is refused', async () => {
    const { service, runs } = build({ keeper: KEEPER_PUB });
    await expect(
      service.save(user(UserRole.PUBLISHER, 'user-other'), dto as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(runs.save).not.toHaveBeenCalled();
  });

  it('the chairman of that week saves it, stamped now', async () => {
    const { service, runs } = build();
    const now = new Date('2026-10-14T19:45:00Z');
    const saved = await service.save(
      user(UserRole.ELDER, CHAIR_USER),
      dto as never,
      now,
    );
    expect(runs.save).toHaveBeenCalled();
    expect(saved.savedAt).toEqual(now);
    expect(saved.weekStartDate).toBe(WEEK);
    expect(saved.segments[0]).toEqual({ ...dto.segments[0], startSec: null });
    expect(saved.startedAt).toBeNull(); // an older app sends no start
  });

  it('when each part began, and the meeting, are kept (16 October 2026)', async () => {
    const { service } = build();
    const saved = await service.save(user(UserRole.ELDER, CHAIR_USER), {
      ...dto,
      startedAt: '2026-10-14T17:00:40.000Z',
      segments: [{ ...dto.segments[0], startSec: 1712 }],
    } as never);
    expect(saved.segments[0].startSec).toBe(1712);
    expect(saved.startedAt).toEqual(new Date('2026-10-14T17:00:40.000Z'));
  });

  it('an admin may too', async () => {
    const { service, runs } = build({ chair: null });
    await service.save(user(UserRole.ADMIN), dto as never);
    expect(runs.save).toHaveBeenCalled();
  });

  it('another elder may not — he did not run the meeting', async () => {
    const { service, runs } = build();
    await expect(
      service.save(user(UserRole.ELDER), dto as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(runs.save).not.toHaveBeenCalled();
  });

  it('nor anyone when no chairman is named', async () => {
    const { service } = build({ chair: null });
    await expect(
      service.save(user(UserRole.ELDER, CHAIR_USER), dto as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a day that is not a Monday is refused', async () => {
    const { service } = build();
    await expect(
      service.save(user(UserRole.ADMIN), {
        ...dto,
        weekStartDate: '2026-10-14',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('finishing again replaces the row with the new saving time', async () => {
    const old = {
      id: 'r1',
      congregationId: TENANT,
      weekStartDate: WEEK,
      savedAt: new Date('2026-10-14T19:00:00Z'),
      segments: [],
    };
    const { service, runs } = build({ stored: old });
    const now = new Date('2026-10-14T19:50:00Z');
    const saved = await service.save(
      user(UserRole.ELDER, CHAIR_USER),
      dto as never,
      now,
    );
    expect(runs.create).not.toHaveBeenCalled();
    expect(saved.id).toBe('r1');
    expect(saved.savedAt).toEqual(now);
  });
});

describe("after the meeting's day (16 October 2026)", () => {
  it('a result kept already is not replaced — the 9:16:38 run of 16 October', async () => {
    const stored = { id: 'r1', weekStartDate: WEEK, totalSec: 6331 };
    const { service, runs } = build({ stored, over: true });
    const err = await service
      .save(user(UserRole.ELDER, CHAIR_USER), dto)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CONDUCT_RESULT_KEPT',
    });
    expect(runs.save).not.toHaveBeenCalled();
  });

  it('a result arriving late, with none kept, is still taken — the hall had no signal', async () => {
    const { service, runs } = build({ stored: null, over: true });
    await service.save(user(UserRole.ELDER, CHAIR_USER), dto);
    expect(runs.save).toHaveBeenCalled();
  });
});

describe('reading how the meeting ran', () => {
  const savedAt = new Date('2026-10-14T19:45:00Z');
  const stored = {
    id: 'r1',
    congregationId: 'c1',
    weekStartDate: WEEK,
    eventType: 'midweek',
    savedAt,
    segments: [],
  };

  it('the counsel brother reads it (16 October 2026)', async () => {
    const { service } = build({ stored: { ...stored } });
    expect(
      await service.find(
        user(UserRole.ELDER, ADVISER_USER),
        WEEK,
        new Date('2026-10-15T10:00:00Z'),
      ),
    ).toMatchObject({ id: 'r1', keepUntil: '2026-10-18' });
  });

  it('the Life and Ministry overseer reads it, and an admin', async () => {
    const { service } = build({ stored: { ...stored } });
    expect(
      await service.find(user(UserRole.ELDER, LMO_USER), WEEK, savedAt),
    ).toMatchObject({ id: 'r1' });
    expect(
      await service.find(user(UserRole.ADMIN), WEEK, savedAt),
    ).toMatchObject({ id: 'r1' });
  });

  it('the chairman does not — he saw it on his own screen when it ended', async () => {
    const { service } = build({ stored });
    await expect(
      service.find(user(UserRole.ELDER, CHAIR_USER), WEEK, savedAt),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('nor an elder, a ministerial servant or a publisher without those responsibilities', async () => {
    const { service } = build({ stored });
    for (const role of [
      UserRole.ELDER,
      UserRole.MINISTERIAL_SERVANT,
      UserRole.PUBLISHER,
    ]) {
      await expect(
        service.find(user(role), WEEK, savedAt),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it(`is read through the ${CONDUCT_RUN_KEEP_DAYS}th day after the meeting, in the congregation's calendar (28 October 2026)`, async () => {
    // Wednesday 14 October → through Sunday 18 October, Berlin time.
    const { service } = build({ stored: { ...stored } });
    expect(
      await service.find(
        user(UserRole.ADMIN),
        WEEK,
        new Date('2026-10-18T21:30:00Z'), // 23:30 on Sunday in Berlin
      ),
    ).toMatchObject({ keepUntil: '2026-10-18' });
    expect(
      await service.find(
        user(UserRole.ADMIN),
        WEEK,
        new Date('2026-10-18T22:30:00Z'), // 00:30 on Monday in Berlin
      ),
    ).toBeNull();
  });

  it('counts from the day it was saved when the week has no day', async () => {
    const { service } = build({ stored: { ...stored }, noDay: true });
    expect(
      await service.find(
        user(UserRole.ADMIN),
        WEEK,
        new Date('2026-10-18T12:00:00Z'),
      ),
    ).toMatchObject({ keepUntil: '2026-10-18' });
  });

  it('no run is null, not an error', async () => {
    const { service } = build({ stored: null });
    expect(await service.find(user(UserRole.ADMIN), WEEK)).toBeNull();
  });
});

describe('the nightly deletion', () => {
  it('deletes the runs whose days are over, and only those', async () => {
    const { service, runs } = build();
    runs.find.mockResolvedValue([
      // Wednesday 14 October: kept through the 18th.
      {
        id: 'old',
        congregationId: 'c1',
        weekStartDate: WEEK,
        eventType: 'midweek',
        savedAt: new Date('2026-10-14T19:45:00Z'),
      },
      // Wednesday 21 October: kept through the 25th.
      {
        id: 'new',
        congregationId: 'c1',
        weekStartDate: '2026-10-19',
        eventType: 'midweek',
        savedAt: new Date('2026-10-21T19:45:00Z'),
      },
    ]);
    const n = await service.deleteExpired(new Date('2026-10-19T03:50:00Z'));
    expect(n).toBe(3); // what the repository answered
    expect(runs.delete).toHaveBeenCalledWith(['old']);
  });

  it("a deleted result's numbers lose their week; a kept one's keep it", async () => {
    const { service, runs, averages } = build();
    runs.find.mockResolvedValue([
      {
        id: 'old',
        congregationId: 'c1',
        weekStartDate: WEEK,
        eventType: 'midweek',
        savedAt: new Date('2026-10-14T19:45:00Z'),
      },
      {
        id: 'new',
        congregationId: 'c1',
        weekStartDate: '2026-10-19',
        eventType: 'midweek',
        savedAt: new Date('2026-10-21T19:45:00Z'),
      },
    ]);
    await service.deleteExpired(new Date('2026-10-19T03:50:00Z'));
    expect(averages.seal).toHaveBeenCalledTimes(1);
    expect(averages.seal).toHaveBeenCalledWith('c1', WEEK, 'midweek');
  });

  it('deletes nothing while every run is within its days', async () => {
    const { service, runs } = build();
    runs.find.mockResolvedValue([
      {
        id: 'a',
        congregationId: 'c1',
        weekStartDate: WEEK,
        eventType: 'midweek',
        savedAt: new Date('2026-10-14T19:45:00Z'),
      },
    ]);
    expect(await service.deleteExpired(new Date('2026-10-18T12:00:00Z'))).toBe(
      0,
    );
    expect(runs.delete).not.toHaveBeenCalled();
  });
});

describe("before the meeting's day (R-73, 22 November 2026)", () => {
  it("THE CASE: a run before the day is not kept as the meeting's result", async () => {
    const { service, runs } = build({ before: true });
    await expect(
      service.save(user(UserRole.ELDER, CHAIR_USER), dto as never),
    ).rejects.toMatchObject({ response: { code: 'CONDUCT_RESULT_EARLY' } });
    expect(runs.save).not.toHaveBeenCalled();
  });
});

describe('what the result teaches the forecast (R-76)', () => {
  it('a saved meeting is handed to the averages; «Это была проба» takes it back', async () => {
    const { service, averages } = build({ keeper: KEEPER_PUB });
    await service.save(user(UserRole.PUBLISHER, KEEPER_USER), dto as never);
    expect(averages.record).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'midweek',
      expect.any(Array),
    );
    // The week of «today» (21.10) — a wipe is allowed until its day is over.
    await service.drop(user(UserRole.ADMIN, 'admin'), '2026-10-19');
    expect(averages.forget).toHaveBeenCalled();
  });

  it('the averages failing does not fail a result already saved', async () => {
    const { service, averages, runs } = build({ keeper: KEEPER_PUB });
    averages.record.mockRejectedValueOnce(new Error('duplicate key'));
    await expect(
      service.save(user(UserRole.PUBLISHER, KEEPER_USER), dto as never),
    ).resolves.toBeTruthy();
    expect(runs.save).toHaveBeenCalled();
  });

  it('a refused result teaches nothing', async () => {
    const { service, averages } = build({ before: true });
    await expect(
      service.save(user(UserRole.ELDER, CHAIR_USER), dto as never),
    ).rejects.toBeTruthy();
    expect(averages.record).not.toHaveBeenCalled();
  });
});

describe('what is kept of a meeting that began by itself (R-84, R-85)', () => {
  const admin = user(UserRole.ADMIN);
  const startedAt = '2026-10-14T10:00:00Z';

  it('a try-out ended before the hour of the meeting leaves no result', async () => {
    const { service, runs, averages } = build({ tryOut: true });
    await expect(
      service.save(admin, { ...dto, startedAt }),
    ).rejects.toMatchObject({ response: { code: 'CONDUCT_RESULT_EARLY' } });
    expect(runs.save).not.toHaveBeenCalled();
    expect(averages.record).not.toHaveBeenCalled();
  });

  it('an unmeasured part is kept as such; a measured one as before', async () => {
    const { service } = build();
    const saved = await service.save(admin, {
      ...dto,
      segments: [{ ...dto.segments[0], measured: false }, dto.segments[0]],
    });
    expect(saved.segments[0].measured).toBe(false);
    expect(saved.segments[1]).not.toHaveProperty('measured');
  });

  it('how the link did is kept; an app that does not count it leaves null', async () => {
    const { service } = build();
    expect(
      await service.save(admin, { ...dto, linkDrops: 3, linkDropSec: 95 }),
    ).toMatchObject({ linkDrops: 3, linkDropSec: 95 });
    // Out of range: cut to the meeting, never a refused result.
    expect(
      await service.save(admin, { ...dto, linkDrops: 1, linkDropSec: 90_000 }),
    ).toMatchObject({ linkDropSec: dto.totalSec });
    expect(await service.save(admin, dto)).toMatchObject({
      linkDrops: null,
      linkDropSec: null,
    });
  });
});
