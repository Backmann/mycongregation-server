/**
 * Load the cleaning instruction pictures into the database (cleaning R-10).
 *
 *   … | docker compose exec -T server node dist/src/guide-images/cli.js
 *
 * Reads ONE JSON object from standard input: { "<name>": "<base64 webp>", … }
 * — the pack kept in the private stand repository. Each picture is checked
 * (name, webp, size) before anything is written; one bad picture and nothing
 * is written. A picture that is already there unchanged is left alone.
 */
import { DataSource } from 'typeorm';
import { config as loadEnv } from 'dotenv';
import { GuideImage } from '../entities/guide-image.entity';
import {
  GUIDE_IMAGE_MAX_BYTES,
  GUIDE_IMAGE_NAME,
  GuideImagesService,
  isWebp,
} from './guide-images.service';
import { SnakeNamingStrategy } from '../common/snake-naming.strategy';

loadEnv({ quiet: true });

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<number> {
  const pack = JSON.parse(await readStdin()) as Record<string, string>;
  const pictures = Object.entries(pack).map(
    ([name, b64]) => [name, Buffer.from(b64, 'base64')] as const,
  );
  const bad = pictures.filter(
    ([name, b]) =>
      !GUIDE_IMAGE_NAME.test(name) ||
      !isWebp(b) ||
      b.length > GUIDE_IMAGE_MAX_BYTES,
  );
  if (pictures.length === 0 || bad.length) {
    process.stderr.write(
      `Nothing written. Bad pictures: ${bad.map(([n]) => n).join(', ') || '(empty pack)'}\n`,
    );
    return 1;
  }
  const db = new DataSource({
    type: 'postgres',
    host: process.env.POSTGRES_HOST,
    port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
    username: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DB,
    ssl:
      process.env.POSTGRES_SSL === 'true'
        ? { rejectUnauthorized: false }
        : false,
    entities: [GuideImage],
    namingStrategy: new SnakeNamingStrategy(),
  });
  await db.initialize();
  try {
    const service = new GuideImagesService(db.getRepository(GuideImage));
    const count = { new: 0, changed: 0, same: 0 };
    for (const [name, b] of pictures) count[await service.put(name, b)] += 1;
    process.stderr.write(
      `Pictures: ${pictures.length} — new ${count.new}, changed ${count.changed}, unchanged ${count.same}\n`,
    );
    return 0;
  } finally {
    await db.destroy();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`${(err as Error).stack ?? String(err)}\n`);
    process.exit(1);
  },
);
