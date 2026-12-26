import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every library of the production server is one its code imports (26 December
 * 2026). Four had stayed behind after the code that used them was gone, and
 * each brought others: whatever is found in such a one is a hole in the
 * server for nothing.
 */
const ROOT = join(__dirname, '..', '..');

/** Needed without being imported, and by whom. */
const NOT_IMPORTED: Record<string, string> = {
  multer: '@nestjs/platform-express brings it; listed here to hold its version',
  passport: '@nestjs/passport and passport-jwt',
  pg: 'TypeORM loads it by name',
  'reflect-metadata': 'the decorators of Nest and TypeORM',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.ts$/.test(p) && !/\.spec\.ts$/.test(p) ? [p] : [];
  });
}

it('the server has no library that its code does not use', () => {
  const { dependencies } = JSON.parse(
    readFileSync(join(ROOT, 'package.json'), 'utf8'),
  ) as { dependencies: Record<string, string> };
  const used = new Set<string>();
  for (const f of sources(join(ROOT, 'src'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(
      /(?:from|import|require\(|import\()\s*['"]([^'".][^'"]*)['"]/g,
    )) {
      const [a, b] = m[1].split('/');
      used.add(a.startsWith('@') ? `${a}/${b}` : a);
    }
  }
  const idle = Object.keys(dependencies).filter(
    (d) => !used.has(d) && !(d in NOT_IMPORTED),
  );
  expect(idle).toEqual([]);
  // The exceptions are still there, and still needed as such.
  expect(
    Object.keys(NOT_IMPORTED).filter(
      (d) => !(d in dependencies) || used.has(d),
    ),
  ).toEqual([]);
});
