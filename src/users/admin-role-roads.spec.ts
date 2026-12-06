import { readFileSync } from 'fs';
import { join } from 'path';
import * as ts from 'typescript';
import { deriveRoleFromAppointment } from '../publishers/derive-role';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { UserRole } from '../common/enums/user-role.enum';

/**
 * Every road to the administrator's role (users audit, 6 December 2026).
 *
 * Making somebody an administrator is told to every administrator and to the
 * coordinator of the body of elders (UsersService.tellAdminChange). A notice
 * on one road would let another pass in silence, so this holds the list.
 *
 * The compiler, not a pattern, decides what is a write of the login's role:
 * other tables have a `role` too (circuit overseer, push subscriptions), and
 * `user.role = x; save(user)` has no object literal at all.
 */
const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');
const USER_FILE = join(SRC, 'entities', 'user.entity.ts');

const ALLOWED = new Set([
  'users/users.service.ts#updateRoleByAdmin',
  'users/users.service.ts#syncRoleFromAppointment',
  'users/users.service.ts#createUserByAdmin',
  // The congregation's first administrator, who makes himself.
  'auth/auth.service.ts#bootstrap',
]);

function program(): ts.Program {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(ROOT, 'tsconfig.json'),
    { incremental: false, noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
  );
  if (!config) throw new Error('tsconfig.json could not be read');
  const files = config.fileNames.filter(
    (f) =>
      f.startsWith(SRC) &&
      !/\.spec\.ts$/.test(f) &&
      !f.includes('/migrations/'),
  );
  return ts.createProgram(files, config.options);
}

/** Is this symbol the `role` declared on the User entity? */
function isUserRole(sym: ts.Symbol | undefined): boolean {
  return !!sym?.declarations?.some(
    (d) =>
      d.getSourceFile().fileName === USER_FILE &&
      ts.isPropertyDeclaration(d) &&
      d.name.getText() === 'role',
  );
}

function methodOf(node: ts.Node): string {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name) {
      return n.name.getText();
    }
  }
  return '?';
}

/** Methods that store what they are given; reads (find, count) are not. */
const WRITE_METHODS = new Set([
  'create',
  'save',
  'update',
  'insert',
  'upsert',
  'merge',
  'preload',
  'values',
  'set',
]);

/** A query built on the table by its name: `.update('users').set({…})`. */
const USERS_BY_NAME = /\.(?:update|into|insert)\(\s*['"`]"?users"?['"`]\s*\)/;

/**
 * Is this value, standing as `arg` of `call` (at `path` inside it), a role
 * of the User being written? A literal handed to a generic method takes its
 * own type as the "contextual" one, so the parameter of the chosen signature
 * is asked instead.
 */
function writesUserRole(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  arg: ts.Expression,
  path: string[],
): boolean {
  const callee = call.expression;
  const name = ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : callee.getText();
  const i = call.arguments.indexOf(arg);
  // Object.assign(user, { role }): the target says what it is.
  if (callee.getText() === 'Object.assign') {
    if (i < 1) return false;
    return hasUserRole(flat(checker.getTypeAtLocation(call.arguments[0])));
  }
  if (!WRITE_METHODS.has(name)) return false;
  if (path.length === 0 && USERS_BY_NAME.test(callee.getText())) return true;
  const sig = checker.getResolvedSignature(call);
  const param = sig?.getParameters()[i];
  if (!param) return false;
  let t: ts.Type | undefined = checker.getTypeOfSymbolAtLocation(param, call);
  for (const key of path) {
    const prop = t?.getProperty(key);
    t = prop ? checker.getTypeOfSymbolAtLocation(prop, call) : undefined;
  }
  // create<Entity, Like extends DeepPartial<Entity>>(target, like) infers the
  // parameter from the value itself; what the call makes says what it is.
  const made =
    path.length === 0 ? unwrap(checker, checker.getTypeAtLocation(call)) : [];
  return hasUserRole([...flat(t), ...made]);
}

function hasUserRole(types: ts.Type[]): boolean {
  return types.some((part) => isUserRole(part.getProperty('role')));
}

/** The same question for an object literal, wherever it stands. */
function literalWritesUserRole(
  checker: ts.TypeChecker,
  obj: ts.ObjectLiteralExpression,
): boolean {
  // Climb out of nesting; a search condition is not a write.
  let top: ts.Node = obj;
  const path: string[] = [];
  while (
    ts.isPropertyAssignment(top.parent) ||
    ts.isObjectLiteralExpression(top.parent) ||
    ts.isArrayLiteralExpression(top.parent)
  ) {
    if (ts.isPropertyAssignment(top.parent)) {
      if (top.parent.name.getText() === 'where') return false;
      path.unshift(top.parent.name.getText());
    }
    top = top.parent;
  }
  const call = top.parent;
  if (ts.isCallExpression(call) && call.arguments.includes(top as never)) {
    return writesUserRole(checker, call, top as ts.Expression, path);
  }
  // const patch = { role }; …update(id, patch) — judged where it is passed.
  if (ts.isVariableDeclaration(top.parent) && top.parent.initializer === top) {
    return false;
  }
  return hasUserRole(flat(checker.getContextualType(obj)));
}

function flat(t: ts.Type | undefined): ts.Type[] {
  const parts = t?.isUnion() ? t.types : t ? [t] : [];
  return parts.flatMap((p) => (p.isIntersection() ? p.types : [p]));
}

/** User out of Promise<User>, User[], Promise<(User & X)[]>. */
function unwrap(checker: ts.TypeChecker, t: ts.Type): ts.Type[] {
  return flat(t).flatMap((p) => {
    const inner = checker.getTypeArguments(p as ts.TypeReference);
    const name = p.getSymbol()?.getName();
    if ((name === 'Promise' || name === 'Array') && inner.length === 1) {
      return unwrap(checker, inner[0]);
    }
    return [p];
  });
}

function writesOfRole(): string[] {
  const p = program();
  const checker = p.getTypeChecker();
  const found: string[] = [];
  for (const sf of p.getSourceFiles()) {
    if (!sf.fileName.startsWith(SRC) || sf.fileName === USER_FILE) continue;
    const rel = sf.fileName.slice(SRC.length + 1);
    const visit = (node: ts.Node): void => {
      let hit = false;
      // { role: x } given where a User (or a part of one) is written.
      if (
        (ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node)) &&
        node.name.getText() === 'role' &&
        ts.isObjectLiteralExpression(node.parent)
      ) {
        hit = literalWritesUserRole(checker, node.parent);
      }
      // const patch = { role }; …update(id, patch): a name handed to a write,
      // standing for a literal with a role in it.
      if (ts.isCallExpression(node)) {
        for (const arg of node.arguments) {
          if (!ts.isIdentifier(arg)) continue;
          const decl = checker.getSymbolAtLocation(arg)?.valueDeclaration;
          if (
            decl &&
            ts.isVariableDeclaration(decl) &&
            decl.initializer &&
            ts.isObjectLiteralExpression(decl.initializer) &&
            decl.initializer.properties.some(
              (pr) => pr.name?.getText() === 'role',
            ) &&
            writesUserRole(checker, node, arg, [])
          ) {
            hit = true;
          }
        }
      }
      // user.role = x
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        node.left.name.text === 'role'
      ) {
        hit = isUserRole(checker.getSymbolAtLocation(node.left.name));
      }
      // Raw SQL on the users table, with or without an alias.
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateExpression(node)) &&
        (/\bUPDATE\s+"?users"?\b[\s\S]*?\bSET\b[\s\S]*\brole\b/i.test(
          node.getText(),
        ) ||
          /\bINSERT\s+INTO\s+"?users"?\b[\s\S]*\brole\b/i.test(node.getText()))
      ) {
        hit = true;
      }
      if (hit) found.push(`${rel}#${methodOf(node)}`);
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return found;
}

describe('the roads to the administrator role', () => {
  const writes = writesOfRole();

  it('finds the writes it knows of (the search itself works)', () => {
    expect(new Set(writes)).toEqual(ALLOWED);
  });

  it('no code writes a login role outside the known methods', () => {
    expect(writes.filter((w) => !ALLOWED.has(w))).toEqual([]);
  });

  it('the methods that make or unmake an administrator say so', () => {
    // The role itself, and the sign-in of an administrator closed or opened
    // with his card: a departure, a merge, a restore within 30 days.
    const tellers: [string, string][] = [
      ['users/users.service.ts', 'updateRoleByAdmin'],
      ['users/users.service.ts', 'createUserByAdmin'],
      ['publishers/publishers.service.ts', 'remove'],
      ['publishers/publishers.service.ts', 'reopenClosedOnDeparture'],
      ['publishers/card-merge.service.ts', 'merge'],
    ];
    for (const [file, name] of tellers) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const start = text.search(
        new RegExp(`\\n {2}(?:private )?async ${name}\\(`),
      );
      expect([file, name, start > 0]).toEqual([file, name, true]);
      const end = text.indexOf('\n  }\n', start + 1);
      expect([
        name,
        text.slice(start, end).includes('tellAdminChange('),
      ]).toEqual([name, true]);
    }
  });

  it('the role that follows an appointment is never the administrator', () => {
    for (const a of Object.values(PublisherAppointment)) {
      expect(deriveRoleFromAppointment(a)).not.toBe(UserRole.ADMIN);
    }
  });
});
