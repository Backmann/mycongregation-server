/**
 * May the server be replaced now?
 *
 *   docker compose exec -T server node dist/src/release-window/cli.js
 *
 * Says one word — «quiet» or «meeting» — and nothing else: the log of the
 * deploy is public, so neither an hour nor whose meeting it is. Any failure
 * ends with another code and no word, and the release decides without it
 * (scripts/release-container.sh). Reads only.
 */
import { AppDataSource } from '../data-source';
import { meetingNow } from './release-window';

async function main(): Promise<void> {
  await AppDataSource.initialize();
  try {
    process.stdout.write(
      (await meetingNow(AppDataSource)) ? 'meeting' : 'quiet',
    );
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch(() => {
  process.exitCode = 1;
});
