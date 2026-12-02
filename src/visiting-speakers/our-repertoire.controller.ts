import { Body, Controller, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { SetOurRepertoireDto } from './dto/set-our-repertoire.dto';
import { OurRepertoireService } from './our-repertoire.service';

/**
 * The repertoire of one of our brothers, kept by the talk coordinator
 * (rights in the service). The whole list is sent each time: an edit is
 * «these are his talks», not a stream of additions that two phones could
 * interleave.
 */
@Controller('our-speakers')
export class OurRepertoireController {
  constructor(private readonly service: OurRepertoireService) {}

  @Put(':publisherId/talks')
  set(
    @TenantId() tenantId: string,
    @Param('publisherId', ParseUUIDPipe) publisherId: string,
    @Body() dto: SetOurRepertoireDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.set(
      tenantId,
      publisherId,
      dto.talkNumbers,
      user,
      dto.previous,
    );
  }
}
