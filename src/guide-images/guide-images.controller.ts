import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { GuideImagesService } from './guide-images.service';

/**
 * The cleaning instruction pictures (cleaning R-10, 5 December 2026). The
 * list — to a signed-in person; a picture — to a valid signed address only.
 * Writing is not here: the platform owner loads the set with the CLI
 * (guide-images/cli.ts), which needs no web route at all.
 */
@Controller('guide-images')
export class GuideImagesController {
  constructor(private readonly service: GuideImagesService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Public()
  @Get('file/:name')
  async file(
    @Param('name') name: string,
    @Query('v') v: string,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @Res() res: Response,
  ) {
    const row = GuideImagesService.verify(name, v, Number(exp), sig)
      ? await this.service.file(name)
      : null;
    // A wrong signature and a missing picture read the same from outside.
    if (!row || row.sha256.slice(0, 16) !== v) {
      throw new NotFoundException();
    }
    res.setHeader('Content-Type', row.contentType);
    res.setHeader('Content-Length', String(row.bytes));
    // The address names the version: it never changes under the cache.
    res.setHeader('Cache-Control', 'private, max-age=2592000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(row.content);
  }
}
