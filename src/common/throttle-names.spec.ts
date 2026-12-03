import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A limit written under a name nobody reads is no limit (3 December 2026).
 *
 * ThrottlerModule is set up with two limiters, `short` and `long`
 * (app.module.ts). @Throttle({ default: … }) writes metadata for a limiter
 * called `default`, which the guard never asks for — the route keeps only the
 * global limits, while the code reads as if it had its own. Found by the
 * independent review of the sign-in code.
 *
 * The lines below were written that way before this check and have never
 * been in force. Putting them in force changes what live features allow (a
 * hall's Wi-Fi is one address for everybody), so each waits for its own
 * decision; nothing new may join them.
 */
const DORMANT = new Set([
  'auth/auth.controller.ts:invite/redeem',
  'auth/auth.controller.ts:invite/resend',
  'auth/auth.controller.ts:stage/unlock',
  'territories/territories.controller.ts::token/take',
  'territories/territories.controller.ts::token/mark',
]);

const LIMITERS = ['short', 'long'];

function controllers(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...controllers(p));
    else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

describe('every @Throttle names a limiter that exists', () => {
  const root = join(__dirname, '..');
  const found: string[] = [];
  for (const file of controllers(root)) {
    const src = readFileSync(file, 'utf8');
    const re = /@Throttle\(\{\s*([a-zA-Z]+)\s*:/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      if (LIMITERS.includes(m[1])) continue;
      // The route it guards: the @Get/@Post/… among the same decorators,
      // above or below it.
      const start = Math.max(
        src.lastIndexOf('*/', m.index),
        src.lastIndexOf('}\n', m.index),
      );
      const end = src.indexOf(') {', m.index);
      const block = src.slice(start, end < 0 ? m.index + 600 : end);
      const route = /@(?:Get|Post|Put|Patch|Delete)\(\s*'([^']*)'/.exec(block);
      found.push(`${file.slice(root.length + 1)}:${route?.[1] ?? '?'}`);
    }
  }

  it('finds no new limit under an unknown name', () => {
    expect(found.filter((f) => !DORMANT.has(f))).toEqual([]);
  });

  it('keeps the list of dormant ones true', () => {
    // A dormant line put in force (or removed) leaves the list here.
    expect([...DORMANT].filter((d) => !found.includes(d))).toEqual([]);
  });
});
