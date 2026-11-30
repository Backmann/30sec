/**
 * Who may see a correct answer, and when.
 *
 * The rule existed before this file — written once, correctly, inside
 * TournamentsService.getGameState:
 *
 *     const canSeeCorrectAnswer = isAdmin || phase === 'judging' || userAlreadyJudged;
 *
 * and nowhere else. Five other endpoints answered the same question for
 * themselves, and four of them answered it wrong: the public vote results, a
 * player's own answer list, a spectator's saved answers and the profile answer
 * history all handed out the correct answer of a question that was still being
 * read aloud. A sixth, GET /tournaments/:id, handed out the text of every
 * question in the tournament before the match began.
 *
 * None of those were careless in isolation. Each endpoint was written to serve
 * its own page, and the page it served had no business knowing the answer yet.
 * The fault was structural: a rule copied is a rule that drifts, and a rule
 * that is nobody's responsibility drifts silently.
 *
 * So it lives here now, as one function and one redactor, and
 * AnswerDisclosureInterceptor applies it to every response that leaves the API
 * whether the handler remembered to or not. An endpoint that genuinely needs
 * to reveal an answer says so out loud with @RevealsAnswers() and then decides
 * for itself — which makes every such place a single greppable line rather
 * than an accident waiting in a Prisma `include`.
 */

/** Roles that may always see an answer: they run the game or judge it. */
const PRIVILEGED_ROLES = new Set(['ADMIN', 'SUPERADMIN', 'JUDGE']);

/**
 * Keys that hold a correct answer, in every spelling the codebase uses.
 *
 * `correctAnswerLocalized` is the column; `correctAnswer` is what the mappers
 * rename it to on the way out; `answerImages` are pictures OF the answer — for
 * an illustrated question they ARE the answer, which is exactly how they were
 * missed by the one sanitiser that did exist.
 */
export const ANSWER_KEYS: readonly string[] = [
  'correctAnswerLocalized',
  'correctAnswer',
  'answerImages',
];

export type ViewerRole = string | null | undefined;

/** True for an administrator or a judge — someone whose job needs the answer. */
export function maySeeAnswers(role: ViewerRole): boolean {
  return typeof role === 'string' && PRIVILEGED_ROLES.has(role);
}

/**
 * The canonical rule, for one viewer and one question in one match.
 *
 * Reveal when:
 *   - the viewer runs or judges the game; or
 *   - the reveal has happened for everyone (the judging phase); or
 *   - this viewer's own answer has already been ruled on — their score for
 *     this question is settled, so nothing is left to gain; or
 *   - the match is over. A finished tournament is a published one: its
 *     questions and answers are the archive, the voting page and the player's
 *     own history.
 *
 * Note what is deliberately NOT a reason: being a participant, having
 * submitted an answer, or the question merely having been launched. A player
 * who answers in three seconds must not be able to read the answer while
 * everyone else is still thinking — nor pass it to them.
 */
export function mayRevealCorrectAnswer(opts: {
  role?: ViewerRole;
  phase?: string | null;
  tournamentStatus?: string | null;
  viewerAnswerJudged?: boolean;
}): boolean {
  if (maySeeAnswers(opts.role)) return true;
  if (opts.tournamentStatus && opts.tournamentStatus !== 'LIVE') return true;
  if (opts.phase === 'judging') return true;
  return opts.viewerAnswerJudged === true;
}

/**
 * The same question for a view the server PUSHES, where the answer is
 * stricter — and deliberately so.
 *
 * mayRevealCorrectAnswer above is the rule for a screen that asks: once
 * answering is over nobody can gain from the answer, so a player who reloads
 * their page during judging is given it. That is right for a request, and
 * wrong for a push. Three reasons:
 *
 *   - The reveal is the moment the game is built around. A synchronised
 *     reveal that arrives after the answer has already appeared on screen is
 *     not a reveal.
 *   - The clock ending and the reveal are not the same instant. The
 *     end-to-end match caught the gap at 128ms with a 600ms question; with a
 *     30-second answering window and a host still ruling, it is seconds.
 *   - Automatic acceptance judges a player at the moment they submit. Their
 *     own answer being settled is a reason to show them the answer when they
 *     ask for it — they typed it, they know it — but not a reason to put it
 *     on their screen while the question is still being read aloud.
 *
 * So a pushed view carries the answer only to whoever runs the game, once the
 * room has been shown it, or once the match is over and the whole thing is an
 * archive.
 */
export function mayShowAnswerInLiveView(opts: {
  role?: ViewerRole;
  tournamentStatus?: string | null;
  revealed?: boolean;
}): boolean {
  if (maySeeAnswers(opts.role)) return true;
  if (opts.tournamentStatus && opts.tournamentStatus !== 'LIVE') return true;
  return opts.revealed === true;
}

/**
 * How deep to walk. Responses here nest at most about five levels
 * (tournament → questions → question → localizations → item); the cap exists
 * so a cycle or an unexpectedly deep structure cannot spin.
 */
const MAX_DEPTH = 8;

/**
 * A copy of `value` with every answer-bearing key removed, at any depth.
 *
 * Only plain objects and arrays are walked. A Date, a Prisma Decimal, a Buffer
 * — anything with its own prototype — is passed through untouched, because
 * rebuilding one from its enumerable keys quietly destroys it. That restraint
 * is the difference between a redactor and a corrupter.
 *
 * The input is never mutated: services hand the same object to other code.
 */
export function redactAnswers<T>(value: T): T {
  return walk(value, 0) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function walk(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return value;

  if (Array.isArray(value)) {
    return value.map((item) => walk(item, depth + 1));
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (ANSWER_KEYS.includes(key)) continue;
      out[key] = walk(item, depth + 1);
    }
    return out;
  }

  return value;
}

/**
 * True if an answer-bearing key appears anywhere in `value` AND carries
 * something.
 *
 * `correctAnswer: undefined` and `answerImages: []` are how the handlers that
 * decide for themselves say "not yet" — JSON drops the first and the second
 * is empty — so neither counts as disclosure. Anything else under one of
 * these keys does.
 *
 * Used by the tests to state the property directly ("this response carries no
 * answer") rather than by listing the fields each endpoint happens to return.
 */
export function containsAnswerKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false;
  if (Array.isArray(value)) return value.some((item) => containsAnswerKey(item, depth + 1));
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (ANSWER_KEYS.includes(key) && !isEmpty(item)) return true;
      if (containsAnswerKey(item, depth + 1)) return true;
    }
  }
  return false;
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  return Array.isArray(value) && value.length === 0;
}
