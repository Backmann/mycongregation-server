import { GuideImagesService } from '../../src/guide-images/guide-images.service';
import { Harness, startHarness } from './harness';

/**
 * THE CLEANING INSTRUCTION PICTURES (cleaning R-10, 5 December 2026): the
 * list to a signed-in person only; a picture by a signed address only.
 */
const webp = (fill: number) =>
  Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([16, 0, 0, 0]),
    Buffer.from('WEBPVP8 '),
    Buffer.alloc(8, fill),
  ]);

describe('cleaning instruction pictures (real database)', () => {
  let h: Harness;
  let service: GuideImagesService;

  beforeAll(async () => {
    h = await startHarness();
    service = h.app.get(GuideImagesService);
    await service.put('wc-weekly-2', webp(1));
    await h.addUser({ login: 'gipub', role: 'publisher' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('nobody signed out gets the list', async () => {
    expect((await h.as(null).get('/guide-images')).status).toBe(401);
  });

  it('a signed-in person gets the list; its address shows the picture to anybody holding it', async () => {
    const list = await h.as('gipub').get('/guide-images');
    expect(list.status).toBe(200);
    const one = list.body.find(
      (x: { name: string }) => x.name === 'wc-weekly-2',
    );
    expect(one).toBeTruthy();
    const pic = await h
      .as(null)
      .get(one.url)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(pic.status).toBe(200);
    expect(pic.headers['content-type']).toBe('image/webp');
    expect(Buffer.compare(pic.body as Buffer, webp(1))).toBe(0);
  });

  it('a wrong signature, an old version or a lapsed address shows nothing', async () => {
    const [one] = (await h.as('gipub').get('/guide-images')).body as {
      url: string;
    }[];
    const u = new URL(`http://x${one.url}`);
    const bad = (p: Record<string, string>) => {
      const q = new URLSearchParams(u.search);
      for (const [k, v] of Object.entries(p)) q.set(k, v);
      return `${u.pathname}?${q}`;
    };
    expect(
      (
        await h
          .as(null)
          .get(bad({ sig: 'x' + u.searchParams.get('sig')!.slice(1) }))
      ).status,
    ).toBe(404);
    expect((await h.as(null).get(bad({ exp: '1000' }))).status).toBe(404);
    // Another picture under the same signature: not shown.
    expect(
      (await h.as(null).get(bad({}).replace('wc-weekly-2', 'wc-weekly-3')))
        .status,
    ).toBe(404);
    // The picture replaced: the old address stops showing it.
    await service.put('wc-weekly-2', webp(2));
    expect((await h.as(null).get(one.url)).status).toBe(404);
  });

  it('takes only webp pictures with a known name', async () => {
    await expect(service.put('../etc', webp(3))).rejects.toThrow();
    await expect(
      service.put('wc-weekly-9', Buffer.from('not a picture')),
    ).rejects.toThrow();
    expect(await service.put('wc-weekly-2', webp(2))).toBe('same');
  });
});
