import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { TerritoryLinksService } from './territory-links.service';
import { TerritoryNoCallsService } from './territory-no-calls.service';
import { CreateNoCallDto, UpdateNoCallDto } from './dto/no-call.dto';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { TerritoriesService } from './territories.service';
import { EditTerritoryDto } from './dto/card.dto';
import { OutlineDto } from './dto/outline.dto';
import { AddressCheckDto } from './dto/address-check.dto';
import type { TerritoryCategory } from '../entities/territory.entity';
import { TerritoryOutlineService } from './territory-outline.service';
import { TerritoryReshapeService } from './territory-reshape.service';
import { TerritoryBusinessesService } from './territory-businesses.service';
import { PaperDto } from './dto/assignment.dto';
import { TerritorySplitsService } from './territory-splits.service';
import {
  DivideDto,
  MarkStreetDto,
  MoveStreetDto,
  PreviewDivisionDto,
  TakeStreetDto,
} from './dto/split.dto';
import {
  AddBusinessesDto,
  EditBusinessDto,
  MarkBusinessDto,
} from './dto/business.dto';
import {
  CreateTerritoryDto,
  MergeCheckDto,
  MergeDto,
  NewCheckDto,
  SplitDto,
  SplitLineDto,
} from './dto/reshape.dto';
import { TerritoryAssignmentsService } from './territory-assignments.service';
import { TerritoryHistoryService } from './territory-history.service';
import { TerritoryDutyService } from './territory-duty.service';
import { HomesSurveyService } from './homes-survey.service';
import { MemberHomesService } from './member-homes.service';
import { HomeMarksService } from './home-marks.service';
import { HomeMarkDto } from './dto/home-mark.dto';
import {
  AssignTerritoryDto,
  CampaignDto,
  PrintLinksDto,
  MeetingTerritoryDto,
  SummaryQueryDto,
  TransferAssignmentDto,
  PastAssignmentDto,
  HistoryQueryDto,
  BoundaryS54Dto,
  BoundaryFileDto,
  CompleteAssignmentDto,
  EditAssignmentDto,
  ExtendAssignmentDto,
  ReturnAssignmentDto,
} from './dto/assignment.dto';
import {
  ImportAssignmentsDto,
  ImportBoundaryDto,
  ImportNoCallsDto,
  ImportTerritoriesDto,
} from './dto/import.dto';

/**
 * The territory section (11 November 2026). Who may do what is decided in
 * TerritoryAccessService, not by a guard: whether the service committee
 * sees the section depends on the records having been confirmed, which a
 * guard reading responsibilities alone cannot know.
 */
@Controller('territories')
export class TerritoriesController {
  constructor(
    private readonly service: TerritoriesService,
    private readonly given: TerritoryAssignmentsService,
    private readonly history: TerritoryHistoryService,
    private readonly duty: TerritoryDutyService,
    private readonly links: TerritoryLinksService,
    private readonly noCalls: TerritoryNoCallsService,
    private readonly outline: TerritoryOutlineService,
    private readonly reshape: TerritoryReshapeService,
    private readonly businesses: TerritoryBusinessesService,
    private readonly splits: TerritorySplitsService,
    private readonly homesSurveyService: HomesSurveyService,
    private readonly homeMarks: HomeMarksService,
    private readonly memberHomes: MemberHomesService,
  ) {}

  /** The door: what the user may open, and the territories he has a part in. */
  @Get('access')
  async access(@CurrentUser() user: AuthenticatedUser) {
    const [a, mine, mayAsk] = await Promise.all([
      this.service.accessOf(user),
      this.given.mine(user),
      this.duty.mayAsk(user),
    ]);
    return {
      ...a,
      // «Мои участки» for everyone a territory may be given to: there he
      // asks for one (17 November 2026).
      mayAsk,
      mine: mine.map((t) => ({
        id: t.id,
        number: t.number,
        dueOn: t.assignment.dueOn,
        mine: t.assignment.mine,
        forGroupName: t.assignment.forGroupName,
      })),
    };
  }

  /** The holder's and his group's territories, with their shapes. */
  @Get('mine')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.given.mine(user);
  }

  /**
   * Is an address found on the map, while it is typed — by anybody signed in,
   * for his own (R-78). In the body, so that it is in no log of addresses
   * asked for; twenty a minute are plenty for one hand.
   */
  @Post('address-check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ short: { limit: 20, ttl: 60_000 } })
  checkAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AddressCheckDto,
  ) {
    return this.memberHomes.check(user, dto.address);
  }

  /** Where the congregation's people live: the servant's alone (R-75). */
  @Get('member-homes')
  @Header('Cache-Control', 'no-store')
  whereTheyLive(@CurrentUser() user: AuthenticatedUser) {
    return this.memberHomes.homes(user);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user);
  }

  @Get('boundary')
  boundary(@CurrentUser() user: AuthenticatedUser) {
    return this.service.boundary(user);
  }

  /** The S-13 of a kept service year, for printing. */
  @Get('s13')
  s13(
    @CurrentUser() user: AuthenticatedUser,
    @Query('serviceYear') serviceYear?: string,
    @Query('category') category?: string,
  ) {
    const y = serviceYear ? Number(serviceYear) : undefined;
    return this.service.s13(
      user,
      y !== undefined && Number.isInteger(y) ? y : undefined,
      category === 'business' ? 'business' : 'residential',
    );
  }

  /**
   * What happened to the territories (17 November 2026): one territory's
   * journal with `territoryId`, «Что происходит» without.
   */
  @Get('history')
  historyOf(
    @CurrentUser() user: AuthenticatedUser,
    @Query() q: HistoryQueryDto,
  ) {
    return this.history.history(user, q);
  }

  /** A month of the territories, for the service committee. */
  // ------------------------------- the holder's duty (17 November 2026) --

  /** «Мои участки» beside the territories: past lines, request, progress. */
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.duty.me(user);
  }

  /** «Попросить участок». */
  @Post('requests')
  ask(@CurrentUser() user: AuthenticatedUser) {
    return this.duty.ask(user);
  }

  /** He takes his request back. */
  @Delete('requests/mine')
  cancelAsk(@CurrentUser() user: AuthenticatedUser) {
    return this.duty.cancel(user);
  }

  /** The keepers' «Пока нет свободных». */
  @Post('requests/:id/not-now')
  notNow(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.duty.notNow(user, id);
  }

  /** Territories not worked for two years or longer. */
  @Get('coverage/long')
  longUnworked(@CurrentUser() user: AuthenticatedUser) {
    return this.duty.longUnworked(user);
  }

  /** The date of the branch's S-54 behind the boundary in force. */
  @Patch('boundary/s54')
  setS54(@CurrentUser() user: AuthenticatedUser, @Body() dto: BoundaryS54Dto) {
    return this.duty.setS54(user, dto.s54On);
  }

  /** What a new boundary from the branch would leave outside. */
  @Post('boundary/preview')
  previewBoundary(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BoundaryFileDto,
  ) {
    return this.duty.previewBoundary(user, dto.geometry);
  }

  /** A new boundary from the branch replaces the one in force. */
  @Post('boundary/replace')
  replaceBoundary(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BoundaryFileDto,
  ) {
    return this.duty.replaceBoundary(
      user,
      dto.geometry,
      dto.s54On,
      dto.description as Record<string, string> | undefined,
    );
  }

  @Get('summary')
  summary(@CurrentUser() user: AuthenticatedUser, @Query() q: SummaryQueryDto) {
    return this.service.summary(user, q.month);
  }

  /** The meetings for field service the user conducts, with what they may go to. */
  @Get('my-meetings')
  myMeetings(@CurrentUser() user: AuthenticatedUser) {
    return this.given.myMeetings(user);
  }

  @Put('meetings/:meetingId')
  setMeetingTerritory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('meetingId', ParseUUIDPipe) meetingId: string,
    @Body() dto: MeetingTerritoryDto,
  ) {
    return this.given.setMeetingTerritory(
      user,
      meetingId,
      dto.territoryId ?? null,
    );
  }

  /** Links (and, if asked, addresses) for printed territory maps. */
  @Post('print-links')
  @HttpCode(HttpStatus.OK)
  printLinks(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PrintLinksDto,
  ) {
    return this.links.printLinks(user, dto.assignmentIds, !!dto.withNoCalls);
  }

  /** «Обработаны в кампанию». */
  @Post('campaign')
  campaign(@CurrentUser() user: AuthenticatedUser, @Body() dto: CampaignDto) {
    return this.given.campaign(user, dto.territoryIds, dto.workedOn);
  }

  @Get('checks')
  checks(@CurrentUser() user: AuthenticatedUser) {
    return this.service.checks(user);
  }

  /** Out of use (12 November 2026). */
  /**
   * The next free number like the given one («Hamm42» → «Hamm74»); for a
   * business territory with no example, in the congregation's language's
   * own pattern («Д-1», «G-1»).
   */
  @Get('next-number')
  nextNumber(
    @CurrentUser() user: AuthenticatedUser,
    @Query('like') like?: string,
    @Query('category') category?: string,
  ) {
    return this.reshape.suggestNumber(
      user,
      like,
      category === 'business' ? 'business' : 'residential',
    );
  }

  /** A new territory drawn by hand: what it would hold (12 November 2026). */
  @Post('new/check')
  @HttpCode(HttpStatus.OK)
  newCheck(@CurrentUser() user: AuthenticatedUser, @Body() dto: NewCheckDto) {
    return this.reshape.createCheck(
      user,
      dto.geometry,
      (dto.category ?? 'residential') as TerritoryCategory,
    );
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateTerritoryDto,
  ) {
    return this.reshape.create(user, dto);
  }

  /** Houses no territory holds, grouped into spots (12 November 2026). */
  @Get('gaps')
  gaps(@CurrentUser() user: AuthenticatedUser) {
    return this.service.gaps(user);
  }

  /**
   * The homes survey (14 November 2026): what the cadastre says the
   * buildings are against what is counted now. Changes nothing.
   */
  @Get('homes-survey')
  homesSurvey(@CurrentUser() user: AuthenticatedUser) {
    return this.homesSurveyService.survey(user);
  }

  /** The register of houses in a box, for the editor (12 November 2026). */
  @Get('houses')
  houses(@CurrentUser() user: AuthenticatedUser, @Query('box') box?: string) {
    return this.outline.housesIn(user, box);
  }

  @Get('archived')
  archived(@CurrentUser() user: AuthenticatedUser) {
    return this.service.archived(user);
  }

  @Post('import/boundary')
  importBoundary(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ImportBoundaryDto,
  ) {
    return this.service.importBoundary(user, dto);
  }

  @Post('import/territories')
  importTerritories(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ImportTerritoriesDto,
  ) {
    return this.service.importTerritories(user, dto);
  }

  @Post('import/assignments')
  importAssignments(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ImportAssignmentsDto,
  ) {
    return this.service.importAssignments(user, dto);
  }

  @Post('import/no-calls')
  importNoCalls(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ImportNoCallsDto,
  ) {
    return this.service.importNoCalls(user, dto);
  }

  @Post('import/reset')
  @HttpCode(HttpStatus.OK)
  reset(@CurrentUser() user: AuthenticatedUser) {
    return this.service.reset(user);
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  verify(@CurrentUser() user: AuthenticatedUser) {
    return this.service.verify(user);
  }

  // ---- giving out and taking back ----

  /** Who lives in this territory: for the same readers as «Где живут» (R-75). */
  @Get(':id/member-homes')
  @Header('Cache-Control', 'no-store')
  whoLivesHere(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.memberHomes.homesIn(user, id);
  }

  /** The person first: how far the territories are from his home (R-77). */
  @Get('near-home/:publisherId')
  @Header('Cache-Control', 'no-store')
  nearHome(
    @CurrentUser() user: AuthenticatedUser,
    @Param('publisherId', ParseUUIDPipe) publisherId: string,
  ) {
    return this.memberHomes.nearHome(user, publisherId);
  }

  /** How far their homes are from it: the same readers, the same journal (R-76). */
  @Get(':id/near')
  @Header('Cache-Control', 'no-store')
  near(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.memberHomes.near(user, id);
  }

  @Get(':id/candidates')
  candidates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.given.candidates(user, id);
  }

  @Post(':id/assign')
  assign(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignTerritoryDto,
  ) {
    return this.given.assign(user, id, dto);
  }

  /** A line of the S-13 from before the app («начать учёт с бумаги»). */
  @Post(':id/past')
  addPast(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PastAssignmentDto,
  ) {
    return this.given.addPast(user, id, dto);
  }

  @Post('assignments/:id/complete')
  @HttpCode(HttpStatus.OK)
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteAssignmentDto,
  ) {
    return this.given.complete(user, id, dto);
  }

  @Post('assignments/:id/return')
  @HttpCode(HttpStatus.OK)
  giveBack(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReturnAssignmentDto,
  ) {
    return this.given.giveBack(user, id, dto);
  }

  @Post('assignments/:id/extend')
  @HttpCode(HttpStatus.OK)
  extend(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExtendAssignmentDto,
  ) {
    return this.given.extend(user, id, dto);
  }

  /** A two-hour link to open the map in the phone's browser. */
  @Post('assignments/:id/view-link')
  @HttpCode(HttpStatus.OK)
  viewLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.links.viewLink(user, id);
  }

  /** A link without login until the day it is due; replaces the last one. */
  @Post('assignments/:id/share-link')
  @HttpCode(HttpStatus.OK)
  shareLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.links.shareLink(user, id);
  }

  @Delete('assignments/:id/share-link')
  revokeShare(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.links.revokeShare(user, id);
  }

  /** A group's territory to the group's new overseer. */
  @Post('assignments/:id/transfer')
  transfer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransferAssignmentDto,
  ) {
    return this.given.transfer(user, id, dto);
  }

  @Patch('assignments/:id')
  edit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditAssignmentDto,
  ) {
    return this.given.edit(user, id, dto);
  }

  @Delete('assignments/:id')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.given.remove(user, id);
  }

  /** «Отменить» right after «Обработан» / «Вернуть»: held again, marks back. */
  @Post('assignments/:id/unend')
  @HttpCode(200)
  unendAssignment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.given.unend(user, id);
  }

  /** «Отменить» after removing a line: the same line, within minutes. */
  @Post('assignments/:id/restore')
  @HttpCode(200)
  restoreAssignment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.given.restore(user, id);
  }

  // «Не посещать» kept by hand (12 November 2026).
  @Get('no-calls/review')
  noCallsReview(@CurrentUser() user: AuthenticatedUser) {
    return this.noCalls.review(user);
  }

  @Post(':id/no-calls')
  addNoCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateNoCallDto,
  ) {
    return this.noCalls.create(user, id, dto);
  }

  @Patch('no-calls/:id')
  editNoCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateNoCallDto,
  ) {
    return this.noCalls.update(user, id, dto);
  }

  @Post('no-calls/:id/keep')
  @HttpCode(200)
  keepNoCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.noCalls.keep(user, id);
  }

  @Delete('no-calls/:id')
  removeNoCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.noCalls.remove(user, id);
  }

  /** «Отменить» after a delete: the same address comes back. */
  @Post('no-calls/:id/restore')
  @HttpCode(200)
  restoreNoCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.noCalls.restore(user, id);
  }

  /** The card corrected by hand (12 November 2026). */
  @Patch(':id')
  editCard(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditTerritoryDto,
  ) {
    return this.service.editCard(user, id, dto);
  }

  /** What a boundary drawn again would do, without saving (12 November 2026). */
  @Post(':id/outline/check')
  @HttpCode(HttpStatus.OK)
  checkOutline(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OutlineDto,
  ) {
    return this.outline.check(user, id, dto);
  }

  @Put(':id/outline')
  saveOutline(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OutlineDto,
  ) {
    return this.outline.save(user, id, dto);
  }

  @Post(':id/outline/undo')
  @HttpCode(HttpStatus.OK)
  undoOutline(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.outline.undo(user, id);
  }

  /** Cutting a free territory in two along a line (12 November 2026). */
  @Post(':id/split/check')
  @HttpCode(HttpStatus.OK)
  splitCheck(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SplitLineDto,
  ) {
    return this.reshape.splitCheck(user, id, dto.line);
  }

  @Post(':id/split')
  @HttpCode(HttpStatus.OK)
  split(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SplitDto,
  ) {
    return this.reshape.split(user, id, dto);
  }

  /** Joining two free neighbours of the same kind (12 November 2026). */
  @Post(':id/merge/check')
  @HttpCode(HttpStatus.OK)
  mergeCheck(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeCheckDto,
  ) {
    return this.reshape.mergeCheck(user, id, dto.otherId);
  }

  @Post(':id/merge')
  @HttpCode(HttpStatus.OK)
  merge(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeDto,
  ) {
    return this.reshape.merge(user, id, dto);
  }

  /** Undoes the last cut, join or new territory, while nothing happened since. */
  @Post(':id/reshape/undo')
  @HttpCode(HttpStatus.OK)
  undoReshape(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reshape.undo(user, id);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  archive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.archive(user, id);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  restore(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.restore(user, id);
  }

  /** «Сверить перенесённые» (4 December 2026, R-68). */
  @Get('reconcile')
  reconcile(@CurrentUser() user: AuthenticatedUser) {
    return this.given.reconcile(user);
  }

  /** «Выдача и приём»: people, what is out, who had what (13 November 2026). */
  @Get('desk')
  async desk(@CurrentUser() user: AuthenticatedUser) {
    const desk = await this.given.desk(user);
    // 17 November 2026: who asks for a territory, how far the overdue ones
    // are worked, and how the whole territory is covered in a year.
    const overdue = desk.out.filter(
      (o: { dueOn: string | null }) => o.dueOn !== null && o.dueOn < desk.today,
    );
    return {
      ...desk,
      ...(await this.service.sizes(user)),
      requests: await this.duty.openRequests(user.congregationId),
      progress: await this.duty.progressOf(
        user.congregationId,
        overdue.map((o: { assignmentId: string; territoryId: string }) => ({
          id: o.assignmentId,
          territoryId: o.territoryId,
        })),
      ),
      coverage: await this.duty.coverage(user.congregationId),
    };
  }

  /** Into the queue of paper maps, or out of it once printed. */
  @Put('assignments/:id/paper')
  paper(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PaperDto,
  ) {
    return this.given.paper(user, id, dto.wanted);
  }

  // ------------------------ a territory divided between groups ---------
  // (13 November 2026). Not «split»: that is cutting a territory in two.

  /** Today's division of the territory, its marks, who may do what. */
  @Get(':id/division')
  division(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.splits.ofToday(user, id);
  }

  @Post(':id/division')
  divide(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DivideDto,
  ) {
    return this.splits.divide(
      user,
      id,
      { parts: dto.parts, mode: dto.mode, smaller: dto.smaller },
      !!dto.again,
    );
  }

  /** A division to look at before handing out: saved nowhere. */
  @Post(':id/division/preview')
  @HttpCode(200)
  previewDivision(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PreviewDivisionDto,
  ) {
    return this.splits.preview(user, id, dto);
  }

  /** Today's division taken away: its links stop; the marks stay. */
  @Delete('divisions/:id')
  removeDivision(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.splits.remove(user, id);
  }

  /** «Отменить» after taking the day's division away (undo stage 3). */
  @Post('divisions/:id/restore')
  restoreDivision(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.splits.restore(user, id);
  }

  /** A street of a pair that has not started, taken into another part. */
  @Put('divisions/:id/take')
  takeStreet(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MoveStreetDto,
  ) {
    return this.splits.take(user, id, dto.key, dto.to);
  }

  @Put('divisions/:id/move')
  moveStreet(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MoveStreetDto,
  ) {
    return this.splits.move(user, id, dto.key, dto.to);
  }

  @Put('divisions/:id/mark')
  markStreet(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkStreetDto,
  ) {
    return this.splits.mark(user, id, dto.key, dto.walked);
  }

  /** A link without login to one part, good today only. */
  @Post('divisions/:id/parts/:n/link')
  partLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('n') n: string,
  ) {
    return this.splits.partLink(user, id, Number(n));
  }

  // ----------------------------- the list of a business territory --------
  // (13 November 2026)

  // ----------------------------- homes of a territory, keepers' marks ---
  // (15 November 2026)

  /** Where the «не посещать» addresses stand on the territory's map. */
  @Get(':id/no-call-places')
  noCallPlaces(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.noCalls.places(user, id);
  }

  /**
   * A two-hour link to the map of a territory whether it is given out or
   * not, for those who see all of them.
   */
  @Post(':id/view-link')
  @HttpCode(HttpStatus.OK)
  territoryViewLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.links.territoryLink(user, id);
  }

  @Get(':id/homes')
  homes(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.homeMarks.homesOf(user, id);
  }

  @Put(':id/homes/mark')
  markHome(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HomeMarkDto,
  ) {
    return this.homeMarks.mark(user, id, dto);
  }

  @Get(':id/businesses')
  businessList(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.businesses.list(user, id);
  }

  @Get(':id/businesses/suggest')
  businessSuggest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.businesses.suggest(user, id);
  }

  @Post(':id/businesses')
  businessAdd(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddBusinessesDto,
  ) {
    return this.businesses.add(user, id, dto);
  }

  @Patch('businesses/:id')
  businessEdit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EditBusinessDto,
  ) {
    return this.businesses.edit(user, id, dto);
  }

  @Delete('businesses/:id')
  businessRemove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.businesses.remove(user, id);
  }

  /** «Отменить» after taking a business off the list (undo stage 3). */
  @Post('businesses/:id/restore')
  businessRestore(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.businesses.restore(user, id);
  }

  @Put('businesses/:id/mark')
  businessMark(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkBusinessDto,
  ) {
    return this.businesses.mark(user, id, dto.state ?? null);
  }

  // Last: a fixed path above must win over the id.
  @Get(':id')
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.detail(user, id);
  }
}

/**
 * The page behind a link without login (11 November 2026): one territory's
 * outline and street map. Every link that does not work gets the same plain
 * 404; the answer is never kept by a proxy, sent on as a referrer or indexed.
 */
@Controller('territory-links')
export class TerritoryLinksController {
  constructor(private readonly links: TerritoryLinksService) {}

  @Public()
  @Get(':token')
  async shared(@Param('token') token: string, @Res() res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const out = await this.links.shared(token);
    if (!out) throw new NotFoundException();
    res.status(200).json(out);
  }
}

/**
 * One part of a territory divided between groups, behind a link without
 * login (13 November 2026): its streets, «walked» marks and how many
 * «не посещать» addresses it has — never which. Good on the day of the
 * division only; every link that does not work gets the same plain 404.
 */
@Controller('territory-parts')
export class TerritoryPartsController {
  constructor(private readonly splits: TerritorySplitsService) {}

  private headers(res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }

  @Public()
  @Get(':token')
  async shared(@Param('token') token: string, @Res() res: Response) {
    this.headers(res);
    const out = await this.splits.shared(token);
    if (!out) throw new NotFoundException();
    res.status(200).json(out);
  }

  /**
   * Taking and marking streets by a shared link. No limit of their own: the
   * link carries an HMAC-SHA256 signature (128 bits kept, see
   * territory-splits.service.ts), so there is nothing to guess, and a person
   * marking a whole territory at once must not be stopped. The global limits
   * hold (3 December 2026; the decorators here were never read).
   */
  @Public()
  @Put(':token/take')
  async take(
    @Param('token') token: string,
    @Body() dto: TakeStreetDto,
    @Res() res: Response,
  ) {
    this.headers(res);
    const out = await this.splits.takeShared(token, dto.key);
    if (!out) throw new NotFoundException();
    res.status(200).json(out);
  }

  @Public()
  @Put(':token/mark')
  async mark(
    @Param('token') token: string,
    @Body() dto: MarkStreetDto,
    @Res() res: Response,
  ) {
    this.headers(res);
    const out = await this.splits.markShared(token, dto.key, dto.walked);
    if (!out) throw new NotFoundException();
    res.status(200).json(out);
  }
}
