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

/**
 * The types an object literal is meant to be. A literal handed to a generic
 * method takes its own type as the "contextual" one, so for a call the
 * parameter of the chosen signature is asked instead.
 */
function typesFor(checker: ts.TypeChecker, obj: ts.ObjectLiteralExpression) {
  // Climb out of nesting; a search condition is not a write.
  let top: ts.Node = obj;
  while (
    ts.isPropertyAssignment(top.parent) ||
    ts.isObjectLiteralExpression(top.parent) ||
    ts.isArrayLiteralExpression(top.parent)
  ) {
    if (
      ts.isPropertyAssignment(top.parent) &&
      top.parent.name.getText() === 'where'
    ) {
      return [];
    }
    top = top.parent;
  }
  let t: ts.Type | undefined;
  const call = top.parent;
  if (ts.isCallExpression(call) && call.arguments.includes(top as never)) {
    const callee = call.expression;
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : callee.getText();
    if (!WRITE_METHODS.has(name)) return [];
    const sig = checker.getResolvedSignature(call);
    const i = call.arguments.indexOf(top as never);
    const param = sig?.getParameters()[i];
    if (!param) return [];
    t = checker.getTypeOfSymbolAtLocation(param, call);
    // The literal sits inside the argument: follow the same path down.
    const path: string[] = [];
    for (let m: ts.Node = obj; m !== top; m = m.parent) {
      if (ts.isPropertyAssignment(m.parent)) {
        path.unshift(m.parent.name.getText());
      }
    }
    for (const key of path) {
      const prop = t?.getProperty(key);
      t = prop ? checker.getTypeOfSymbolAtLocation(prop, call) : undefined;
    }
    // create<Entity, Like extends DeepPartial<Entity>>(target, like) infers
    // the parameter from the literal itself; what it makes says what it is.
    if (path.length === 0) {
      const made = unwrap(checker, checker.getTypeAtLocation(call));
      return [...flat(t), ...made];
    }
  } else {
    t = checker.getContextualType(obj);
  }
  return flat(t);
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
    const expectedTypes = (o: ts.ObjectLiteralExpression) =>
      typesFor(checker, o);
    const visit = (node: ts.Node): void => {
      let hit = false;
      // { role: x } given where a User (or a part of one) is written.
      if (
        (ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node)) &&
        node.name.getText() === 'role' &&
        ts.isObjectLiteralExpression(node.parent)
      ) {
        hit = expectedTypes(node.parent).some((part) =>
          isUserRole(part.getProperty('role')),
        );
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
      // Raw SQL on the users table.
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateExpression(node)) &&
        /\bUPDATE\s+"?users"?\s+SET\b[\s\S]*\brole\b/i.test(node.getText())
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

  it('the methods that can make an administrator say so', () => {
    const text = readFileSync(join(SRC, 'users/users.service.ts'), 'utf8');
    for (const name of ['updateRoleByAdmin', 'createUserByAdmin']) {
      const start = text.indexOf(`async ${name}(`);
      expect(start).toBeGreaterThan(0);
      const end = text.indexOf('\n  }\n', start);
      expect(text.slice(start, end)).toContain('this.tellAdminChange(');
    }
  });

  it('the role that follows an appointment is never the administrator', () => {
    for (const a of Object.values(PublisherAppointment)) {
      expect(deriveRoleFromAppointment(a)).not.toBe(UserRole.ADMIN);
    }
  });
});
