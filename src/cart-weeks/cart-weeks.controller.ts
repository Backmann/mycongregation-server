import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { CartWeeksService } from './cart-weeks.service';
import { BuildCartWeekDto } from './dto/build-cart-week.dto';
import { CopyCartWeekDto } from './dto/copy-cart-week.dto';
import {
  CartDeadlineDto,
  CartMemoDto,
  OpenCartWeekDto,
} from './dto/open-cart-week.dto';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { RequireResponsibility } from '../common/decorators/require-responsibility.decorator';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { ResponsibilityGuard } from '../common/guards/responsibility.guard';

const Arranges = () =>
  RequireResponsibility(
    ResponsibilityType.PUBLIC_WITNESSING,
    ResponsibilityType.SERVICE_OVERSEER,
    ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
  );

@Controller('cart-weeks')
export class CartWeeksController {
  constructor(private readonly service: CartWeeksService) {}

  @Get()
  getWeek(
    @TenantId() congregationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('weekStart') weekStart: string,
  ) {
    return this.service.getWeek(congregationId, weekStart, user);
  }

  /** Where to begin: the nearest week with something in it, and open sign-up. */
  @Get('nearest')
  nearest(
    @TenantId() congregationId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.nearest(congregationId, user);
  }

  /** «С кем хотели бы»: whom the stand is open to — names only. */
  @Get('partners')
  partners(
    @TenantId() congregationId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.partnerList(congregationId, user);
  }

  @Get('pairings')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  pairings(@TenantId() congregationId: string, @Query('weeks') weeks?: string) {
    // 1 to 52 weeks; anything else is the usual eight — a bad query string
    // used to reach the database as NaN and come back a 500.
    const n = Number(weeks);
    return this.service.recentPairings(
      congregationId,
      Number.isInteger(n) && n >= 1 && n <= 52 ? n : 8,
    );
  }

  /** What was really served, for the circuit overseer's visit. */
  @Get('archive')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  archive(
    @TenantId() congregationId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.service.archive(congregationId, from, to);
  }

  @Put('memo')
  @HttpCode(204)
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  async memo(@TenantId() congregationId: string, @Body() dto: CartMemoDto) {
    await this.service.setMemo(congregationId, dto.memo ?? null);
  }

  @Post()
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  build(
    @TenantId() congregationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BuildCartWeekDto,
  ) {
    return this.service.buildWeek(congregationId, user.id, dto);
  }

  /** What «Повторить прошлую неделю» would bring to this week, or null. */
  @Get('copy-source')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  copySource(
    @TenantId() congregationId: string,
    @Query('weekStart') weekStart: string,
  ) {
    return this.service.copySource(congregationId, weekStart);
  }

  @Post('copy')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  copy(
    @TenantId() congregationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CopyCartWeekDto,
  ) {
    return this.service.copyWeek(
      congregationId,
      user.id,
      dto.weekStartDate,
      dto.fromWeekStartDate,
    );
  }

  /** For each person who asked this week: what the proposal goes by. */
  @Get(':id/standing')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  async standing(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const week = await this.service.weekById(congregationId, id);
    const ids = await this.service.askingIn(congregationId, id);
    const map = await this.service.standingOf(
      congregationId,
      week.weekStartDate,
      ids,
    );
    return Object.fromEntries(map);
  }

  @Post(':id/open')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  open(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenCartWeekDto,
  ) {
    return this.service.openWeek(congregationId, id, dto.signupUntil);
  }

  @Patch(':id/signup-until')
  @HttpCode(204)
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  async deadline(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CartDeadlineDto,
  ) {
    await this.service.setSignupUntil(
      congregationId,
      id,
      dto.signupUntil ?? null,
    );
  }

  @Post(':id/publish')
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  publish(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.publishWeek(congregationId, id);
  }

  @Post(':id/suggest')
  @HttpCode(200)
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  suggest(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.suggestWeek(congregationId, id, user);
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  async remove(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.service.deleteWeek(congregationId, id);
  }

  /** «Отменить» after deleting a week nobody asked for (3 December 2026). */
  @Post(':id/restore')
  @HttpCode(204)
  @UseGuards(ResponsibilityGuard)
  @Arranges()
  async undelete(
    @TenantId() congregationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.service.undeleteWeek(congregationId, id);
  }
}
