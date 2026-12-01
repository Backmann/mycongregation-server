import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AuditLogService } from '../audit-log/audit-log.service';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AuxiliaryPioneersService } from './auxiliary-pioneers.service';
import { ReportMonthClosure } from '../entities/report-month-closure.entity';
import { PioneerSpell } from '../entities/pioneer-spell.entity';
import { AuxiliaryPioneer } from '../entities/auxiliary-pioneer.entity';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { UserRole } from '../common/enums/user-role.enum';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { setNow, restoreNow } from '../common/testing/set-now';
import { clockStub } from '../common/testing/clock-stub';
import { CongregationClock } from '../common/congregation-clock.service';
import { IsNull } from 'typeorm';

const CONG = 'cong-1';
const admin = { id: 'u-admin', role: UserRole.ADMIN } as never;
const plain = { id: 'u-plain', role: UserRole.PUBLISHER } as never;

describe('AuxiliaryPioneersService', () => {
  let service: AuxiliaryPioneersService;
  let audit: { logEvent: jest.Mock };
  let repo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    remove: jest.Mock;
    softDelete: jest.Mock;
  };
  let publisherRepo: { find: jest.Mock; findOne: jest.Mock };
  let responsibilityRepo: { count: jest.Mock };
  let eventRepo: { find: jest.Mock };
  let closuresRepo: { find: jest.Mock };
  let spellsRepo: { find: jest.Mock };

  afterEach(() => restoreNow());

  beforeEach(async () => {
    repo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => ({ id: 'new', ...v })),
      delete: jest.fn(),
      remove: jest.fn(async (v) => v),
      softDelete: jest.fn(),
    };
    publisherRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
    };
    responsibilityRepo = { count: jest.fn().mockResolvedValue(0) };
    eventRepo = { find: jest.fn().mockResolvedValue([]) };
    closuresRepo = { find: jest.fn().mockResolvedValue([]) };
    spellsRepo = { find: jest.fn().mockResolvedValue([]) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        AuxiliaryPioneersService,
        { provide: CongregationClock, useValue: clockStub() },
        { provide: getRepositoryToken(AuxiliaryPioneer), useValue: repo },
        { provide: getRepositoryToken(Publisher), useValue: publisherRepo },
        {
          provide: getRepositoryToken(Responsibility),
          useValue: responsibilityRepo,
        },
        { provide: getRepositoryToken(SpecialEvent), useValue: eventRepo },
        {
          provide: getRepositoryToken(ReportMonthClosure),
          useValue: closuresRepo,
        },
        { provide: getRepositoryToken(PioneerSpell), useValue: spellsRepo },
        {
          provide: AuditLogService,
          useValue: {
            logCreate: jest.fn(),
            logUpdate: jest.fn(),
            logRawUpdate: jest.fn(),
            logEvent: jest.fn(),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(AuxiliaryPioneersService);
    audit = moduleRef.get(AuditLogService);
  });

  describe('permissions', () => {
    it('admin can manage', async () => {
      await expect(
        service.assertCanManage(CONG, admin),
      ).resolves.toBeUndefined();
    });
    it('a plain publisher without responsibility is forbidden', async () => {
      responsibilityRepo.count.mockResolvedValue(0);
      await expect(service.assertCanManage(CONG, plain)).rejects.toThrow(
        ForbiddenException,
      );
    });
    it('a body coordinator / secretary / service overseer may manage', async () => {
      responsibilityRepo.count.mockResolvedValue(1);
      await expect(
        service.assertCanManage(CONG, plain),
      ).resolves.toBeUndefined();
    });
  });

  describe('create', () => {
    it('rejects an unbaptized publisher', async () => {
      publisherRepo.findOne.mockResolvedValue({
        id: 'p1',
        appointment: PublisherAppointment.UNBAPTIZED_PUBLISHER,
      });
      await expect(
        service.create(CONG, admin, {
          publisherId: 'p1',
          startMonth: '2026-03-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a student', async () => {
      publisherRepo.findOne.mockResolvedValue({
        id: 'p1',
        appointment: PublisherAppointment.STUDENT,
      });
      await expect(
        service.create(CONG, admin, {
          publisherId: 'p1',
          startMonth: '2026-03-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('creates an until-cancelled record (endMonth null)', async () => {
      publisherRepo.findOne.mockResolvedValue({
        id: 'p1',
        appointment: PublisherAppointment.PUBLISHER,
      });
      const saved = await service.create(CONG, admin, {
        publisherId: 'p1',
        startMonth: '2026-03-15',
        untilCancelled: true,
      });
      expect(saved.untilCancelled).toBe(true);
      expect(saved.endMonth).toBeNull();
      expect(saved.startMonth).toBe('2026-03-01');
    });

    it('normalizes months and rejects end before start', async () => {
      publisherRepo.findOne.mockResolvedValue({
        id: 'p1',
        appointment: PublisherAppointment.PUBLISHER,
      });
      await expect(
        service.create(CONG, admin, {
          publisherId: 'p1',
          startMonth: '2026-05-01',
          endMonth: '2026-03-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('listForMonth', () => {
    it('returns active rows with the computed hour goal (April = 15)', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'a1',
          publisherId: 'p1',
          startMonth: '2026-03-01',
          endMonth: null,
          untilCancelled: true,
        },
        {
          id: 'a2',
          publisherId: 'p2',
          startMonth: '2026-01-01',
          endMonth: '2026-02-01',
          untilCancelled: false,
        },
      ]);
      publisherRepo.find.mockResolvedValue([{ id: 'p1', displayName: 'Anna' }]);
      const res = await service.listForMonth(CONG, '2026-04-10');
      expect(res.hourGoal).toBe(15); // April
      expect(res.rows).toHaveLength(1); // only the until-cancelled one is active
      expect(res.rows[0].publisherId).toBe('p1');
    });

    it('ordinary month with no events → 30h', async () => {
      repo.find.mockResolvedValue([]);
      const res = await service.listForMonth(CONG, '2026-07-01');
      expect(res.hourGoal).toBe(30);
    });
  });

  describe('servingNow — what everybody is told', () => {
    afterEach(() => restoreNow());

    const period = (
      publisherId: string,
      startMonth: string,
      endMonth: string | null,
      untilCancelled = false,
    ) => ({
      id: `r-${publisherId}-${startMonth}`,
      publisherId,
      startMonth,
      endMonth,
      untilCancelled,
      note: 'private note',
    });

    it('names those serving in the congregation’s current month, and nobody else', async () => {
      setNow(Date.parse('2026-10-06T10:00:00Z'));
      repo.find.mockResolvedValue([
        period('p-now', '2026-10-01', '2026-10-01'),
        period('p-open', '2026-03-01', null, true),
        period('p-past', '2026-09-01', '2026-09-01'),
        period('p-next', '2026-11-01', '2026-11-01'),
      ]);
      publisherRepo.find.mockImplementation(async ({ where }) =>
        [
          { id: 'p-now', displayName: 'Фукс Зигрид' },
          { id: 'p-open', displayName: 'Альт Ида' },
          { id: 'p-past', displayName: 'Краус Вернер' },
          { id: 'p-next', displayName: 'Розен Дора' },
        ].filter((p) => where.id.value.includes(p.id)),
      );
      const res = await service.servingNow(CONG);
      expect(res).toEqual({
        month: '2026-10-01',
        people: [
          { publisherId: 'p-open', name: 'Альт Ида' },
          { publisherId: 'p-now', name: 'Фукс Зигрид' },
        ],
      });
    });

    it('gives a name and an id — no hours, no terms, no note', async () => {
      setNow(Date.parse('2026-10-06T10:00:00Z'));
      repo.find.mockResolvedValue([period('p-open', '2026-03-01', null, true)]);
      publisherRepo.find.mockResolvedValue([
        { id: 'p-open', displayName: 'Альт Ида' },
      ]);
      const res = await service.servingNow(CONG);
      expect(Object.keys(res).sort()).toEqual(['month', 'people']);
      expect(Object.keys(res.people[0]).sort()).toEqual([
        'name',
        'publisherId',
      ]);
      expect(JSON.stringify(res)).not.toMatch(
        /2026-03|private note|hour|until/i,
      );
    });

    it('names a person once, whatever the number of periods', async () => {
      setNow(Date.parse('2026-10-06T10:00:00Z'));
      repo.find.mockResolvedValue([
        period('p-1', '2026-10-01', '2026-10-01'),
        period('p-1', '2026-08-01', null, true),
      ]);
      publisherRepo.find.mockResolvedValue([
        { id: 'p-1', displayName: 'Эбер Клара' },
      ]);
      const res = await service.servingNow(CONG);
      expect(res.people).toHaveLength(1);
      expect(publisherRepo.find.mock.calls[0][0].where.id.value).toEqual([
        'p-1',
      ]);
    });

    it('asks only for cards that have not been removed, in this congregation', async () => {
      setNow(Date.parse('2026-10-06T10:00:00Z'));
      repo.find.mockResolvedValue([period('p-1', '2026-10-01', '2026-10-01')]);
      await service.servingNow(CONG);
      const { where, select } = publisherRepo.find.mock.calls[0][0];
      expect(where.congregationId).toBe(CONG);
      expect(where.removedAt).toEqual(IsNull());
      expect(select).toEqual({ id: true, displayName: true });
    });

    it('the month is the congregation’s, not the server’s: 23:30 UTC on the 31st is already November in Berlin', async () => {
      setNow(Date.parse('2026-10-31T23:30:00Z'));
      repo.find.mockResolvedValue([
        period('p-oct', '2026-10-01', '2026-10-01'),
        period('p-nov', '2026-11-01', '2026-11-01'),
      ]);
      publisherRepo.find.mockImplementation(async ({ where }) =>
        where.id.value.map((id: string) => ({ id, displayName: id })),
      );
      const res = await service.servingNow(CONG);
      expect(res.month).toBe('2026-11-01');
      expect(res.people.map((p) => p.publisherId)).toEqual(['p-nov']);
    });

    it('nobody serving: an empty list, and no question about publishers', async () => {
      setNow(Date.parse('2026-10-06T10:00:00Z'));
      repo.find.mockResolvedValue([
        period('p-past', '2026-09-01', '2026-09-01'),
      ]);
      const res = await service.servingNow(CONG);
      expect(res.people).toEqual([]);
      expect(publisherRepo.find).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    const existing = {
      id: 'a1',
      congregationId: CONG,
      startMonth: '2026-03-01',
      endMonth: '2026-05-01',
      untilCancelled: false,
    };
    it('changes the start month', async () => {
      repo.findOne.mockResolvedValue({ ...existing });
      const res = await service.update(CONG, admin, 'a1', {
        startMonth: '2024-01-15',
      });
      expect(res.startMonth).toBe('2024-01-01');
    });
    it('switching to until-cancelled clears the end month', async () => {
      repo.findOne.mockResolvedValue({ ...existing });
      const res = await service.update(CONG, admin, 'a1', {
        untilCancelled: true,
      });
      expect(res.untilCancelled).toBe(true);
      expect(res.endMonth).toBeNull();
    });
    it('rejects an end month before the start', async () => {
      repo.findOne.mockResolvedValue({ ...existing });
      await expect(
        service.update(CONG, admin, 'a1', { endMonth: '2026-01-01' }),
      ).rejects.toThrow(BadRequestException);
    });
    it('404 when the record is missing', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        service.update(CONG, admin, 'missing', { startMonth: '2026-03-01' }),
      ).rejects.toThrow(NotFoundException);
    });
    it('forbidden for a non-manager', async () => {
      responsibilityRepo.count.mockResolvedValue(0);
      await expect(
        service.update(CONG, plain, 'a1', { startMonth: '2026-03-01' }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('journal', () => {
    beforeEach(() => {
      setNow(Date.UTC(2026, 6, 15)); // July 2026
    });
    afterEach(() => jest.restoreAllMocks());

    it('classifies upcoming / serving / finished by the current month', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'up',
          publisherId: 'p-up',
          startMonth: '2026-08-01',
          endMonth: '2026-08-01',
          untilCancelled: false,
        }, // future → upcoming
        {
          id: 'now',
          publisherId: 'p-now',
          startMonth: '2026-03-01',
          endMonth: null,
          untilCancelled: true,
        }, // covers July → serving
        {
          id: 'past',
          publisherId: 'p-past',
          startMonth: '2026-01-01',
          endMonth: '2026-02-01',
          untilCancelled: false,
        }, // past → finished
      ]);
      publisherRepo.find.mockResolvedValue([
        { id: 'p-up', displayName: 'Up' },
        { id: 'p-now', displayName: 'Now' },
        { id: 'p-past', displayName: 'Past' },
      ]);
      const rows = await service.journal(CONG);
      const byId = Object.fromEntries(rows.map((r) => [r.id, r.state]));
      expect(byId).toEqual({
        up: 'upcoming',
        now: 'serving',
        past: 'finished',
      });
      // Order: serving, then upcoming, then finished.
      expect(rows.map((r) => r.id)).toEqual(['now', 'up', 'past']);
    });

    it('includes the publisher current pioneer type in each row', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'past',
          publisherId: 'p-reg',
          startMonth: '2026-01-01',
          endMonth: '2026-02-01',
          untilCancelled: false,
        },
      ]);
      publisherRepo.find.mockResolvedValue([
        { id: 'p-reg', displayName: 'Reg', pioneerType: 'regular' },
      ]);
      const rows = await service.journal(CONG);
      expect(rows[0].currentPioneerType).toBe('regular');
    });

    it('a single future month is upcoming, not finished', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'aug',
          publisherId: 'p1',
          startMonth: '2026-08-01',
          endMonth: '2026-08-01',
          untilCancelled: false,
        },
      ]);
      publisherRepo.find.mockResolvedValue([{ id: 'p1', displayName: 'A' }]);
      const rows = await service.journal(CONG);
      expect(rows[0].state).toBe('upcoming');
    });
  });

  describe('stop', () => {
    it('sets endMonth and clears untilCancelled', async () => {
      repo.findOne.mockResolvedValue({
        id: 'a1',
        congregationId: CONG,
        startMonth: '2026-03-01',
        endMonth: null,
        untilCancelled: true,
      });
      const res = await service.stop(CONG, admin, 'a1', {
        endMonth: '2026-07-01',
      });
      expect(res.endMonth).toBe('2026-07-01');
      expect(res.untilCancelled).toBe(false);
    });

    it('404 when the record is missing', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.stop(CONG, admin, 'missing', {})).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('isSelfActiveAuxiliaryPioneer', () => {
    it('false when the user has no publisher record', async () => {
      publisherRepo.findOne.mockResolvedValue(null);
      await expect(
        service.isSelfActiveAuxiliaryPioneer(CONG, plain, '2026-04-01'),
      ).resolves.toBe(false);
    });
    it('true when the resolved publisher is serving that month', async () => {
      publisherRepo.findOne.mockResolvedValue({ id: 'p-self' });
      repo.find.mockResolvedValue([
        { startMonth: '2026-03-01', endMonth: null, untilCancelled: true },
      ]);
      await expect(
        service.isSelfActiveAuxiliaryPioneer(CONG, plain, '2026-04-01'),
      ).resolves.toBe(true);
    });
  });

  describe('myAuxiliaryPioneerStatus', () => {
    it('empty standing when the user has no publisher record', async () => {
      publisherRepo.findOne.mockResolvedValue(null);
      await expect(
        service.myAuxiliaryPioneerStatus(CONG, plain, '2026-07-01'),
      ).resolves.toEqual({
        serving: false,
        current: null,
        upcoming: null,
        hourGoal: null,
      });
    });

    it('returns the period covering the month', async () => {
      publisherRepo.findOne.mockResolvedValue({ id: 'p-self' });
      repo.find.mockResolvedValue([
        {
          startMonth: '2026-07-01',
          endMonth: '2026-09-01',
          untilCancelled: false,
        },
      ]);
      const status = await service.myAuxiliaryPioneerStatus(
        CONG,
        plain,
        '2026-07-01',
      );
      expect(status.serving).toBe(true);
      expect(status.current).toEqual({
        startMonth: '2026-07-01',
        endMonth: '2026-09-01',
        untilCancelled: false,
      });
      expect(status.upcoming).toBeNull();
    });

    it('reports an enrolment that has not started yet', async () => {
      publisherRepo.findOne.mockResolvedValue({ id: 'p-self' });
      repo.find.mockResolvedValue([
        {
          startMonth: '2026-08-01',
          endMonth: '2026-08-01',
          untilCancelled: false,
        },
      ]);
      const status = await service.myAuxiliaryPioneerStatus(
        CONG,
        plain,
        '2026-07-01',
      );
      expect(status.serving).toBe(false);
      expect(status.current).toBeNull();
      expect(status.upcoming?.startMonth).toBe('2026-08-01');
    });

    it('picks the SOONEST of several future enrolments', async () => {
      publisherRepo.findOne.mockResolvedValue({ id: 'p-self' });
      repo.find.mockResolvedValue([
        {
          startMonth: '2026-12-01',
          endMonth: '2026-12-01',
          untilCancelled: false,
        },
        {
          startMonth: '2026-09-01',
          endMonth: '2026-09-01',
          untilCancelled: false,
        },
      ]);
      const status = await service.myAuxiliaryPioneerStatus(
        CONG,
        plain,
        '2026-07-01',
      );
      expect(status.upcoming?.startMonth).toBe('2026-09-01');
    });

    it('a finished period is neither current nor upcoming', async () => {
      publisherRepo.findOne.mockResolvedValue({ id: 'p-self' });
      repo.find.mockResolvedValue([
        {
          startMonth: '2026-03-01',
          endMonth: '2026-04-01',
          untilCancelled: false,
        },
      ]);
      await expect(
        service.myAuxiliaryPioneerStatus(CONG, plain, '2026-07-01'),
      ).resolves.toEqual({
        serving: false,
        current: null,
        upcoming: null,
        hourGoal: null,
      });
    });
  });

  describe('isActiveAuxiliaryPioneer', () => {
    it('true when a period covers the month', async () => {
      repo.find.mockResolvedValue([
        {
          startMonth: '2026-03-01',
          endMonth: null,
          untilCancelled: true,
        },
      ]);
      await expect(
        service.isActiveAuxiliaryPioneer(CONG, 'p1', '2026-09-01'),
      ).resolves.toBe(true);
    });
    it('false when no period covers the month', async () => {
      repo.find.mockResolvedValue([
        {
          startMonth: '2026-03-01',
          endMonth: '2026-04-01',
          untilCancelled: false,
        },
      ]);
      await expect(
        service.isActiveAuxiliaryPioneer(CONG, 'p1', '2026-09-01'),
      ).resolves.toBe(false);
    });
  });

  describe('closeActiveForPublisher', () => {
    it('ends an open until-cancelled period the month before the new pioneer month', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'a1',
          congregationId: CONG,
          publisherId: 'p1',
          startMonth: '2026-05-01',
          endMonth: null,
          untilCancelled: true,
        },
      ]);

      const closed = await service.closeActiveForPublisher(
        CONG,
        'p1',
        '2026-08-01',
      );

      expect(closed).toBe(1);
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'a1',
          endMonth: '2026-07-01',
          untilCancelled: false,
        }),
      );
    });

    it('removes a period that starts on or after the new pioneer month', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'a2',
          congregationId: CONG,
          publisherId: 'p1',
          startMonth: '2026-08-01',
          endMonth: null,
          untilCancelled: true,
        },
      ]);

      const closed = await service.closeActiveForPublisher(
        CONG,
        'p1',
        '2026-08-01',
      );

      expect(closed).toBe(1);
      expect(repo.softDelete).toHaveBeenCalledWith({
        id: 'a2',
        congregationId: CONG,
      });
      // The application's own step: journalled as such, so «Отменить»
      // (restore, which wants a person's DELETE) cannot bring it back.
      expect(audit.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entityId: 'a2',
          action: 'DELETE',
          system: true,
          detail: expect.objectContaining({ reason: 'became_pioneer' }),
        }),
      );
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('a refused report’s month taken back is the application’s own step', async () => {
      // undoJustCreated (ServiceReportsService.undoAuxSpell): journalled as
      // system, so «Отменить» (restore) cannot bring the half-state back.
      repo.findOne.mockResolvedValue({
        id: 'a9',
        congregationId: CONG,
        publisherId: 'p1',
        startMonth: '2026-08-01',
        endMonth: '2026-08-01',
        untilCancelled: false,
      });
      await service.undoJustCreated(CONG, 'a9');
      expect(repo.softDelete).toHaveBeenCalledWith({
        id: 'a9',
        congregationId: CONG,
      });
      expect(audit.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entityId: 'a9',
          action: 'DELETE',
          system: true,
        }),
      );
    });

    it('leaves already-ended periods untouched', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'a3',
          congregationId: CONG,
          publisherId: 'p1',
          startMonth: '2026-01-01',
          endMonth: '2026-03-01',
          untilCancelled: false,
        },
      ]);

      const closed = await service.closeActiveForPublisher(
        CONG,
        'p1',
        '2026-08-01',
      );

      expect(closed).toBe(0);
      expect(repo.save).not.toHaveBeenCalled();
      expect(repo.remove).not.toHaveBeenCalled();
    });
  });

  describe('auxiliaryMonthsForPublisher', () => {
    it('returns the set of months covered by periods within the range', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'a1',
          congregationId: CONG,
          publisherId: 'p1',
          startMonth: '2025-10-01',
          endMonth: '2025-12-01',
          untilCancelled: false,
        },
      ]);

      const months = await service.auxiliaryMonthsForPublisher(
        CONG,
        'p1',
        '2025-09',
        '2026-08',
      );

      expect(months.has('2025-09')).toBe(false);
      expect(months.has('2025-10')).toBe(true);
      expect(months.has('2025-11')).toBe(true);
      expect(months.has('2025-12')).toBe(true);
      expect(months.has('2026-01')).toBe(false);
    });

    it('handles an until-cancelled (open-ended) period', async () => {
      repo.find.mockResolvedValue([
        {
          id: 'a2',
          congregationId: CONG,
          publisherId: 'p1',
          startMonth: '2026-06-01',
          endMonth: null,
          untilCancelled: true,
        },
      ]);

      const months = await service.auxiliaryMonthsForPublisher(
        CONG,
        'p1',
        '2025-09',
        '2026-08',
      );

      expect(months.has('2026-05')).toBe(false);
      expect(months.has('2026-06')).toBe(true);
      expect(months.has('2026-08')).toBe(true);
    });
  });
});

/**
 * Pioneers whose card has no date at all.
 *
 * Harmless while every reader asks «is he a pioneer now»; fatal the moment
 * history is kept by spells, because a spell needs a beginning — a man without
 * one would simply cease to have pioneered in any past month. Of ten regular
 * pioneers in the congregation this was written for, eight had neither a date
 * of appointment nor a start of ministry.
 */
describe('AuxiliaryPioneersService.pioneersMissingDate', () => {
  it('asks for pioneers with neither date, and returns them by name', async () => {
    const publisherRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 'p1', displayName: 'Ткаченко Лариса', pioneerType: 'regular' },
        { id: 'p2', displayName: 'Урих Юлия', pioneerType: 'regular' },
      ]),
    };
    const svc = new (AuxiliaryPioneersService as any)(
      { find: jest.fn() },
      publisherRepo,
      { find: jest.fn() },
      { find: jest.fn() },
      { logEvent: jest.fn() },
      { timezoneOf: jest.fn() },
    );

    const out = await svc.pioneersMissingDate('c1');

    expect(out.map((x: { displayName: string }) => x.displayName)).toEqual([
      'Ткаченко Лариса',
      'Урих Юлия',
    ]);
    // Both dates absent, and only permanent pioneers — an ordinary publisher
    // without dates is not missing anything.
    const where = publisherRepo.find.mock.calls[0][0].where;
    expect(where.pioneerSince).toBeDefined();
    expect(where.ministryStartDate).toBeDefined();
    expect(where.pioneerType).toBeDefined();
  });
});
