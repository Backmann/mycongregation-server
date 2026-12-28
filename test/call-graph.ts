import * as path from 'node:path';
import * as ts from 'typescript';

/**
 * Who calls whom, who writes what, and who writes to the journal — read from
 * the types themselves (R-05, 28 December 2026). Only for guards.
 */
export interface Fn {
  /** «songs/songs.service.ts#SongsService.create» */
  id: string;
  /** Tables' entities this very function writes («?» — not told apart). */
  writes: Set<string>;
  /** Writes a line of the journal itself. */
  logs: boolean;
  calls: Set<Fn>;
}
export interface Entry extends Fn {
  /** 'POST songs/bulk-import', 'CRON 45 2 * * *' */
  route: string;
}

const WRITES =
  /^(save|insert|update|delete|remove|softDelete|softRemove|restore|upsert|increment|decrement|recover|into|from)$/;

export function readCallGraph(root: string): {
  functions: Fn[];
  entries: Entry[];
} {
  const cfg = ts.getParsedCommandLineOfConfigFile(
    path.join(root, 'tsconfig.json'),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  )!;
  const files = new Set(
    cfg.fileNames.filter(
      (f) => f.startsWith(path.join(root, 'src/')) && !f.endsWith('.spec.ts'),
    ),
  );
  const program = ts.createProgram([...files], cfg.options);
  const checker = program.getTypeChecker();
  type Decl = ts.MethodDeclaration | ts.FunctionDeclaration;
  const isDecl = (n: ts.Node | undefined): n is Decl =>
    !!n && (ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n));
  const fns = new Map<Decl, Fn>();
  const ours = (d: ts.Node) => files.has(d.getSourceFile().fileName);
  const inJournal = (d: ts.Node) =>
    d.getSourceFile().fileName.endsWith('/audit-log/audit-log.service.ts');

  for (const sf of program.getSourceFiles()) {
    if (!files.has(sf.fileName)) continue;
    const visit = (n: ts.Node) => {
      if (isDecl(n) && n.body) {
        const cls = ts.isClassDeclaration(n.parent) ? n.parent.name?.text : '';
        fns.set(n, {
          id: `${path.relative(path.join(root, 'src'), sf.fileName)}#${cls ? `${cls}.` : ''}${n.name?.getText() ?? ''}`,
          writes: new Set(),
          logs: false,
          calls: new Set(),
        });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  const target = (n: ts.Node): ts.Declaration | undefined => {
    let s = checker.getSymbolAtLocation(n);
    if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    return s?.valueDeclaration;
  };
  /** `Repository<Song>` → «Song»; `m.save(Song, …)` → «Song». */
  const entityOf = (call: ts.CallExpression): string => {
    const on = (call.expression as ts.PropertyAccessExpression).expression;
    const type = checker.getTypeAtLocation(on) as ts.TypeReference;
    const arg = checker.getTypeArguments(type)?.[0]?.symbol?.name;
    if (arg && arg !== '__type' && arg !== 'ObjectLiteral') return arg;
    const [first] = call.arguments;
    if (!first) return '?';
    if (ts.isIdentifier(first) && /^[A-Z]/.test(first.text)) return first.text;
    const t = checker.getTypeAtLocation(first);
    const item = checker.getIndexTypeOfType(t, ts.IndexKind.Number) ?? t;
    return item.symbol?.name && /^[A-Z]/.test(item.symbol.name)
      ? item.symbol.name
      : '?';
  };

  /** A refusal, a look, a copy taken: lines of no change (second review). */
  const isNoChange = (call: ts.CallExpression, name: string): boolean => {
    if (name === 'logViewOnce') return true;
    const [opts] = call.arguments;
    if (!opts || !ts.isObjectLiteralExpression(opts)) return false;
    return opts.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) &&
        p.name.getText() === 'action' &&
        /^'(DENY|VIEW|DOWNLOAD)'$/.test(p.initializer.getText()),
    );
  };

  for (const [decl, fn] of fns) {
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const member = ts.isPropertyAccessExpression(n.expression);
        const name = member
          ? (n.expression as ts.PropertyAccessExpression).name
          : n.expression;
        const d = target(name);
        const text = member ? name.getText() : '';
        if (isDecl(d) && ours(d)) {
          if (inJournal(d) && /^log/.test(text) && !isNoChange(n, text))
            fn.logs = true;
          const called = fns.get(d);
          if (called) fn.calls.add(called);
        } else if (
          member &&
          WRITES.test(text) &&
          d &&
          /node_modules\/typeorm\//.test(d.getSourceFile().fileName) &&
          // `.from(X)` reads unless it follows `.delete()`.
          (text !== 'from' ||
            /\.delete\(\)\s*$/.test(
              (
                n.expression as ts.PropertyAccessExpression
              ).expression.getText(),
            ))
        ) {
          const e = entityOf(n);
          if (e === 'AuditLog') fn.logs = true;
          else fn.writes.add(e);
        }
        if (/^(query|execute)$/.test(text)) {
          for (const m of n
            .getText()
            .matchAll(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+"?([a-z_]{3,})/g))
            fn.writes.add(`sql:${m[1]}`);
        }
      } else if (
        ts.isPropertyAccessExpression(n) &&
        !(ts.isCallExpression(n.parent) && n.parent.expression === n)
      ) {
        // Handed over rather than called: `forEach(this.apply)`.
        const d = target(n.name);
        const handed = isDecl(d) && ours(d) ? fns.get(d) : undefined;
        if (handed) fn.calls.add(handed);
      }
      ts.forEachChild(n, visit);
    };
    visit(decl.body!);
  }

  const entries: Entry[] = [];
  const word = (n: ts.Node | undefined) =>
    n && ts.isStringLiteralLike(n) ? n.text : (n?.getText() ?? '');
  for (const [decl, fn] of fns) {
    if (!ts.isMethodDeclaration(decl)) continue;
    for (const { expression: e } of ts.getDecorators(decl) ?? []) {
      if (!ts.isCallExpression(e)) continue;
      const kind = e.expression.getText();
      if (!/^(Get|Post|Put|Patch|Delete|Cron|Interval|OnEvent)$/.test(kind))
        continue;
      const ctrl = ts
        .getDecorators(decl.parent as ts.ClassDeclaration)
        ?.map((x) => x.expression)
        .find(
          (x): x is ts.CallExpression =>
            ts.isCallExpression(x) && x.expression.getText() === 'Controller',
        );
      const at = [word(ctrl?.arguments[0]), word(e.arguments[0])]
        .filter(Boolean)
        .join('/');
      entries.push(
        Object.assign(Object.create(fn), {
          route: `${kind.toUpperCase()} ${at}`,
        }) as Entry,
      );
    }
  }
  return { functions: [...fns.values()], entries };
}

const fileOf = (f: Fn) => f.id.split('#')[0];

/**
 * Whether the function sees to the journal itself: writes a line, or calls a
 * helper that does nothing else. A callee that writes rows of its own and
 * logs those says nothing about ours — a new person's card once hid behind
 * the status worked out for it.
 */
export const speaks = (f: Fn, depth = 2): boolean =>
  f.logs ||
  (depth > 0 &&
    [...f.calls].some(
      (c) =>
        c !== f &&
        c.writes.size === 0 &&
        (fileOf(c) === fileOf(f) ||
          fileOf(c) === 'assignments/slot-journal.ts') &&
        speaks(c, depth - 1),
    ));

/** Functions reached from here before anyone has spoken, that write. */
export function silentWriters(from: Entry): Set<Fn> {
  const seen = new Set<Fn>();
  const out = new Set<Fn>();
  const next = [Object.getPrototypeOf(from) as Fn];
  while (next.length) {
    const f = next.pop()!;
    if (seen.has(f) || f.id.startsWith('audit-log/')) continue;
    seen.add(f);
    if (speaks(f)) continue;
    if (f.writes.size) out.add(f);
    next.push(...f.calls);
  }
  return out;
}
