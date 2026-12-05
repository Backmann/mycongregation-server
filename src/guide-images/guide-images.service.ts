import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Repository } from 'typeorm';
import { GuideImage } from '../entities/guide-image.entity';

/** Zone and frequency of a step, a zone's tools, or a picture of the rules. */
export const GUIDE_IMAGE_NAME =
  /^(?:(?:wc|sanitary|floors|furniture|glass|kitchen)-(?:(?:zsk|weekly|yearly)-\d{1,2}|tools)|tech-\d{1,2})$/;

/** A picture larger than this is not a cut of a job card. */
export const GUIDE_IMAGE_MAX_BYTES = 400 * 1024;

/** How long an address handed out stays good. */
const LINK_DAYS = 30;

export interface GuideImageLink {
  name: string;
  sha256: string;
  /** Relative to the API: `/guide-images/file/<name>?v=…&exp=…&sig=…`. */
  url: string;
}

/** «RIFF....WEBP» — the only kind of picture taken. */
export function isWebp(b: Buffer): boolean {
  return (
    b.length > 12 &&
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP'
  );
}

/**
 * The cleaning instruction pictures (cleaning R-10).
 *
 * WHY A SIGNED ADDRESS AND NOT THE SIGN-IN HEADER: a picture is drawn by the
 * phone's or the browser's own image loader, which sends no Authorization
 * header and keeps its own cache. So the list is given only to a signed-in
 * person, and each address in it carries its own signature, good for a month
 * and for that version of the picture (`v` is its hash): the loader caches it
 * like any picture, and a new version is a new address.
 */
@Injectable()
export class GuideImagesService {
  constructor(
    @InjectRepository(GuideImage)
    private readonly repo: Repository<GuideImage>,
  ) {}

  private static key(): Buffer {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET is not set');
    // Derived, so that a picture signature can never pass for a token.
    return createHmac('sha256', secret).update('guide-images').digest();
  }

  static sign(name: string, v: string, exp: number): string {
    return createHmac('sha256', GuideImagesService.key())
      .update(`${name}|${v}|${exp}`)
      .digest('base64url');
  }

  static verify(
    name: string,
    v: string,
    exp: number,
    sig: string,
    now = Date.now(),
  ): boolean {
    if (!Number.isFinite(exp) || exp * 1000 < now) return false;
    const want = Buffer.from(GuideImagesService.sign(name, v, exp));
    const got = Buffer.from(sig ?? '');
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /** Every picture, with an address good for a month. */
  async list(now = Date.now()): Promise<GuideImageLink[]> {
    const rows = await this.repo.find({
      select: { name: true, sha256: true },
      order: { name: 'ASC' },
    });
    // Whole days, so that a list asked twice the same day gives the same
    // addresses and the loaders' caches keep working.
    const day = 86400;
    const exp = (Math.floor(now / 1000 / day) + LINK_DAYS) * day;
    return rows.map((r) => {
      const v = r.sha256.slice(0, 16);
      const sig = GuideImagesService.sign(r.name, v, exp);
      return {
        name: r.name,
        sha256: r.sha256,
        url: `/guide-images/file/${r.name}?v=${v}&exp=${exp}&sig=${sig}`,
      };
    });
  }

  async file(name: string): Promise<GuideImage | null> {
    return this.repo.findOne({ where: { name } });
  }

  /** Puts (or replaces) one picture; says whether it was new or changed. */
  async put(
    name: string,
    content: Buffer,
  ): Promise<'new' | 'changed' | 'same'> {
    if (!GUIDE_IMAGE_NAME.test(name)) throw new Error(`bad name: ${name}`);
    if (!isWebp(content)) throw new Error(`not a webp picture: ${name}`);
    if (content.length > GUIDE_IMAGE_MAX_BYTES)
      throw new Error(`too large: ${name} (${content.length} bytes)`);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const old = await this.repo.findOne({
      where: { name },
      select: { name: true, sha256: true },
    });
    if (old?.sha256 === sha256) return 'same';
    await this.repo.save({
      name,
      content,
      contentType: 'image/webp',
      sha256,
      bytes: content.length,
    });
    return old ? 'changed' : 'new';
  }
}
