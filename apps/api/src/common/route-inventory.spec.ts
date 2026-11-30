import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

/**
 * Every route the API exposes, read straight out of the controllers, checked
 * against a list that a person has to edit on purpose.
 *
 * The reason this test exists rather than a set of request tests per endpoint:
 * the dangerous route is never the one someone wrote a test for. It is the
 * nineteenth controller, added in a hurry, where `@UseGuards(JwtAuthGuard)`
 * was left off one method out of six. Nothing fails, nothing looks wrong in
 * review, and the endpoint answers to anyone who finds its URL. The same
 * mistake made the live question pool and other players' answers readable to
 * any signed-in account for months.
 *
 * So the question this test asks is not "does this route refuse me?" but
 * "which routes are open, and is that still the list we agreed on?". A new
 * public route fails the build until someone writes it down here, next to the
 * reason. That is cheap for the person adding an intentionally public route,
 * and it is the only thing that catches the unintentional one.
 *
 * It reads the source rather than booting Nest on purpose: no database, no
 * generated Prisma client, no Redis. It runs on any machine, and it runs
 * inside the image build, which is where a deploy is stopped.
 */

// ─── What is allowed to be open, and why ──────────────────────────────────
//
// Reachable with no token at all. Each line is a deliberate decision.
const PUBLIC_ROUTES: readonly string[] = [
  // Liveness for the container healthcheck and Better Stack. Touches no table.
  'GET /api/health',

  // The public face of the game: ranks, leaderboards, a player's public
  // profile card. Profile fields obey the player's own show_* switches and
  // the response is built field by field (ProfilesService.getPublicProfile).
  'GET /api/ranks',
  'GET /api/leaderboard',
  'GET /api/leaderboard/accuracy',
  'GET /api/players/:nickname',
  'GET /api/players/:nickname/activity',
  'GET /api/achievements/player/:nickname',

  // The live feed for the stream overlay and for anyone watching without an
  // account. Answers only during the judging phase; see getPublicLive().
  'GET /api/tournaments/live/active',
  'GET /api/tournaments/:id/leaderboard',
  'GET /api/tournaments/:id/public-live',
  'GET /api/spectator/live/:tournamentId',

  // The one description of a live match, for every screen — host, player,
  // spectator, stream overlay. Signing in is optional because watching is;
  // what the asker may see is decided inside buildLiveView by the canonical
  // disclosure rule, and the correct answer is not in it until answering is
  // over.
  'GET /api/tournaments/:id/view',

  // Reaction counts and the reaction catalogue — aggregates, no identities.
  'GET /api/reactions/types',
  'GET /api/reactions/:tournamentId/:questionId',

  // The archive of a finished match, which is what people link to. Answers
  // only once the match is no longer LIVE; see VotesService.getResults().
  'GET /api/votes/results/:tournamentId',

  // How many people have asked for a tournament — one number, for the home page.
  'GET /api/tournament-requests/stats/public',

  // Registration, sign-in and recovery. Rate limited individually.
  'POST /api/auth/register',
  'POST /api/auth/login',
  'POST /api/auth/google',
  'POST /api/auth/verify-email',
  'POST /api/auth/forgot-password',
  'POST /api/auth/reset-password',

  // Feedback from a visitor who is not signed in. OptionalJwtAuthGuard
  // attaches the account when there is one, and allows the request when not.
  'POST /api/feedback',
];

// Routes allowed to hand a correct answer to someone who is not an
// administrator or a judge. Each one decides WHEN for itself, through
// mayRevealCorrectAnswer(); the marker only grants the right to decide.
const REVEALING_ROUTES: readonly string[] = [
  // The audience's reveal, during judging.
  'GET /api/tournaments/:id/public-live',
  // Every screen's one view of the match, which carries the answer on the
  // same terms as the screens it replaces.
  'GET /api/tournaments/:id/view',
  // A player's own screen after a reload: at judging, or once their own
  // answer has been ruled on.
  'GET /api/tournaments/:id/game-state',
  // The archive of a match that is over.
  'GET /api/votes/results/:tournamentId',
  // "What did I answer, and what was right" — per row, for finished matches.
  'GET /api/me/history/answers',
];

// Guards that establish who the caller is. OptionalJwtAuthGuard is absent on
// purpose: it permits an anonymous request, so a route behind it is public.
const AUTHENTICATING_GUARDS = ['JwtAuthGuard', 'JwtRefreshGuard'];

// ─── Reading the controllers ──────────────────────────────────────────────

interface Route {
  method: string;
  route: string;
  file: string;
  guards: string[];
  roles: string[];
  reveals: boolean;
}

const HTTP_DECORATORS = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete', 'Head', 'Options', 'All']);
const SRC_DIR = path.join(__dirname, '..');

function controllerFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...controllerFiles(full));
    else if (entry.name.endsWith('.controller.ts')) out.push(full);
  }
  return out;
}

function decoratorsOf(node: ts.Node): ts.Decorator[] {
  return ts.canHaveDecorators(node) ? [...(ts.getDecorators(node) ?? [])] : [];
}

/** `@Get('x')` → { name: 'Get', args: ["'x'"-as-text, …] } */
function readDecorator(decorator: ts.Decorator): { name: string; args: ts.Expression[] } | null {
  const expr = decorator.expression;
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    return { name: expr.expression.text, args: [...expr.arguments] };
  }
  // `@SkipThrottle` without parentheses is legal; nothing here needs its args.
  if (ts.isIdentifier(expr)) return { name: expr.text, args: [] };
  return null;
}

function stringArgs(args: ts.Expression[]): string[] {
  return args.filter(ts.isStringLiteralLike).map((a) => a.text);
}

function identifierArgs(args: ts.Expression[]): string[] {
  return args.filter(ts.isIdentifier).map((a) => a.text);
}

function joinPath(prefix: string, suffix: string): string {
  const parts = [prefix, suffix].map((p) => p.replace(/^\/+|\/+$/g, '')).filter((p) => p.length > 0);
  return '/api' + (parts.length ? '/' + parts.join('/') : '');
}

function parseControllers(): Route[] {
  const routes: Route[] = [];

  for (const file of controllerFiles(SRC_DIR)) {
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );

    source.forEachChild((node) => {
      if (!ts.isClassDeclaration(node)) return;

      let prefix: string | null = null;
      const classGuards: string[] = [];
      let classRoles: string[] | null = null;
      let classReveals = false;

      for (const decorator of decoratorsOf(node)) {
        const read = readDecorator(decorator);
        if (!read) continue;
        if (read.name === 'Controller') prefix = stringArgs(read.args)[0] ?? '';
        if (read.name === 'UseGuards') classGuards.push(...identifierArgs(read.args));
        if (read.name === 'Roles') classRoles = stringArgs(read.args);
        if (read.name === 'RevealsAnswers') classReveals = true;
      }

      // Not a controller — a DTO holder or a helper class in the same file.
      if (prefix === null) return;

      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member)) continue;

        const methodGuards: string[] = [];
        let methodRoles: string[] | null = null;
        let methodReveals = false;
        const verbs: Array<{ verb: string; sub: string }> = [];

        for (const decorator of decoratorsOf(member)) {
          const read = readDecorator(decorator);
          if (!read) continue;
          if (HTTP_DECORATORS.has(read.name)) {
            verbs.push({ verb: read.name.toUpperCase(), sub: stringArgs(read.args)[0] ?? '' });
          }
          if (read.name === 'UseGuards') methodGuards.push(...identifierArgs(read.args));
          if (read.name === 'Roles') methodRoles = stringArgs(read.args);
          if (read.name === 'RevealsAnswers') methodReveals = true;
        }

        for (const { verb, sub } of verbs) {
          routes.push({
            method: verb === 'ALL' ? 'ALL' : verb,
            route: joinPath(prefix as string, sub),
            file: path.relative(SRC_DIR, file),
            // Nest applies both levels.
            guards: [...classGuards, ...methodGuards],
            // Reflector.getAllAndOverride: the handler wins over the class.
            roles: methodRoles ?? classRoles ?? [],
            reveals: methodReveals || classReveals,
          });
        }
      }
    });
  }

  return routes;
}

const routes = parseControllers();
const label = (r: Route) => `${r.method} ${r.route}`;
const isAuthenticated = (r: Route) => r.guards.some((g) => AUTHENTICATING_GUARDS.includes(g));
const sorted = (list: readonly string[]) => [...new Set(list)].sort();

describe('route inventory', () => {
  // If the parser ever stops finding things — a renamed file, a decorator
  // written in a new shape — every assertion below would pass on an empty
  // list. This is the test that notices.
  it('reads the controllers', () => {
    const files = new Set(routes.map((r) => r.file));
    expect(files.size).toBeGreaterThanOrEqual(19);
    expect(routes.length).toBeGreaterThanOrEqual(80);
    // Spot checks on three shapes: class-level guard, method-level guard, and
    // a route with no guard at all.
    expect(routes.map(label)).toContain('GET /api/admin/dashboard');
    expect(routes.map(label)).toContain('POST /api/answers/submit');
    expect(routes.map(label)).toContain('GET /api/health');
  });

  it('every route is either declared public or requires a token', () => {
    const open = routes.filter((r) => !isAuthenticated(r)).map(label);
    expect(sorted(open)).toEqual(sorted(PUBLIC_ROUTES));
  });

  it('nothing is listed as public that is in fact guarded', () => {
    // Keeps the list honest in the other direction: a line left behind after
    // a route was closed would quietly weaken the assertion above.
    const guarded = routes.filter(isAuthenticated).map(label);
    for (const declared of PUBLIC_ROUTES) {
      expect(guarded).not.toContain(declared);
    }
  });

  it('only declared routes may hand out a correct answer', () => {
    const revealing = routes.filter((r) => r.reveals).map(label);
    expect(sorted(revealing)).toEqual(sorted(REVEALING_ROUTES));
  });

  // A route that requires a role but not a token reaches RolesGuard with no
  // user on the request. It used to crash there with a 500; it now answers
  // 403. Neither is what anyone meant, so the pairing is refused here.
  it('a route that requires a role also requires a token', () => {
    const broken = routes
      .filter((r) => r.roles.length > 0 && !isAuthenticated(r))
      .map((r) => `${label(r)} (${r.file}) roles=${r.roles.join(',')}`);
    expect(broken).toEqual([]);
  });

  it('no route mixes a role requirement with an optional login', () => {
    const broken = routes
      .filter((r) => r.roles.length > 0 && r.guards.includes('OptionalJwtAuthGuard'))
      .map((r) => `${label(r)} (${r.file})`);
    expect(broken).toEqual([]);
  });

  it('everything under /api/admin requires an administrator', () => {
    const unprotected = routes
      .filter((r) => r.route.startsWith('/api/admin'))
      .filter((r) => !r.roles.includes('ADMIN') && !r.roles.includes('SUPERADMIN'))
      .map((r) => `${label(r)} (${r.file})`);
    expect(unprotected).toEqual([]);
    // And the prefix is actually in use, so this is not vacuous.
    expect(routes.some((r) => r.route.startsWith('/api/admin'))).toBe(true);
  });

  it('only administrators and judges may write a judgement', () => {
    // The scoreboard is downstream of these three. A role list that loses
    // a name here is a player judging their own answer.
    for (const r of routes.filter((r) => r.route.startsWith('/api/judgements'))) {
      expect(sorted(r.roles)).toEqual(['ADMIN', 'JUDGE', 'SUPERADMIN']);
      expect(isAuthenticated(r)).toBe(true);
    }
    expect(routes.filter((r) => r.route.startsWith('/api/judgements')).length).toBeGreaterThan(0);
  });

  it('the question library stays with administrators', () => {
    // Read access to the library is read access to every answer in it.
    for (const r of routes.filter((r) => r.route.startsWith('/api/questions'))) {
      expect(r.roles).toContain('ADMIN');
      expect(isAuthenticated(r)).toBe(true);
    }
    expect(routes.filter((r) => r.route.startsWith('/api/questions')).length).toBeGreaterThan(0);
  });

  it('no two routes with the same method and path', () => {
    // Two handlers for one path: the first wins and the second is dead code
    // that somebody believes is running.
    const seen = new Map<string, string[]>();
    for (const r of routes) {
      const key = label(r);
      seen.set(key, [...(seen.get(key) ?? []), r.file]);
    }
    const duplicates = [...seen.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([key, files]) => `${key} in ${files.join(' and ')}`);
    expect(duplicates).toEqual([]);
  });
});
