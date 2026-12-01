import { answerKey } from '../common/answer-matching';
import { AnswerGroup, groupAnswers, judgingLoad } from '../common/answer-grouping';
import { maySeeAnswers, mayShowAnswerInLiveView } from '../common/answer-disclosure';
import { derivePhase } from '../common/game-rules';

/**
 * One description of a live match, for one pair of eyes.
 *
 * The live game was built twice. One half pushes — a gateway, sixteen events,
 * state in memory with a copy in Redis, server timers, a reveal buffer. The
 * other half pulls — every screen polling an HTTP route once a second. The
 * trouble was never that there were two; it was that neither was complete.
 * The host's screen, the one the game is run from, did not listen to the
 * socket at all. The player's screen never polled. The spectator did both.
 * So a fault in either path showed up on some screens and not others, which
 * is what "the spectators can see it and I can't" actually is — and no single
 * test could catch it, because on the server both paths were fine on their
 * own.
 *
 * Underneath that sat five separate answers to "what phase is this question
 * in": this module's `derivePhase`, a hand-written copy in the gateway, the
 * transitions inside the timers, the deadlines themselves, and a countdown on
 * every client. Five implementations of one rule do not drift if you are
 * unlucky; they drift the first time one of them is edited.
 *
 * So: one view, built on the server, shaped by audience. Every screen is
 * handed the same description of the same match, and the only thing a client
 * works out for itself is how many seconds are left — from an absolute
 * deadline it is given, which is the one calculation that must be local
 * because it changes between messages.
 *
 * This file is a pure function on purpose. What a spectator may see and what
 * a player may see differ in ways that are easy to get wrong and impossible
 * to see in review, and the only way to hold them still is to be able to ask
 * directly, in a test, without a database.
 */

export interface LiveViewAudience {
  role?: string | null;
  userId?: string | null;
}

export interface LiveViewRawAnswer {
  id: string;
  userId: string;
  nickname?: string | null;
  countryCode?: string | null;
  flagCode?: string | null;
  answerText: string;
  submittedAt?: Date | string | null;
  judged: boolean;
  decision?: string | null;
  reasonCode?: string | null;
  judgementId?: string | null;
  answeredDuringReading?: boolean;
}

export interface LiveViewRaw {
  now: number;
  revision: number;
  tournament: {
    id: string;
    title: string;
    type: string;
    status: string;
    startAt?: Date | string | null;
  };
  totalQuestions: number;
  askedQuestions: number;
  /** The live question's timing state, or null when nothing is in flight. */
  gameState: {
    questionId?: string;
    readingEndsAt?: number;
    answeringEndsAt?: number;
    phase?: string;
  } | null;
  question: {
    questionId: string;
    orderIndex: number;
    localizations: Array<{ language: string; questionText: string; correctAnswer: string }>;
    questionImages?: any[];
    answerImages?: any[];
  } | null;
  participants: Array<{
    userId: string;
    nickname?: string | null;
    countryCode?: string | null;
    flagCode?: string | null;
    scoreUser: number;
    scoreSystem: number;
    matchStatus: string;
  }>;
  answers: LiveViewRawAnswer[];
  /** Reference answers plus the variants the host has taught this question. */
  references: string[];
  /**
   * The question whose synchronised reveal has already been sent, if any.
   *
   * The reveal is still an event in the process rather than a column, so this
   * is the exact fact and not a reconstruction of it. It does not survive a
   * restart, and after one the view stops saying "revealed" for a question
   * whose answer the room has already seen. That direction is the safe one —
   * it hides rather than leaks — and the real fix is `revealedAt` on the
   * question, which is step 5 of the plan.
   */
  revealedQuestionId?: string | null;
  spectatorCount: number;
  onlineCount: number;
}

export interface LiveViewPlayer {
  userId: string;
  nickname: string;
  countryCode?: string | null;
  flagCode?: string | null;
  scoreUser: number;
  scoreSystem: number;
  matchStatus: string;
  answered: boolean;
  /** Present only once the reveal has happened, or for the host. */
  decision?: string | null;
}

export interface LiveView {
  /**
   * Monotonic, so a client can drop a message that arrives out of order.
   * Sockets do not guarantee ordering across a reconnect, and a stale view
   * applied over a newer one is a screen that disagrees with the match.
   */
  revision: number;
  /** The server's clock, so a client can correct for its own being wrong. */
  serverNow: number;
  audience: 'host' | 'player' | 'spectator';
  tournament: LiveViewRaw['tournament'];
  progress: { total: number; asked: number; remaining: number };
  phase: string;
  /** Seconds left at the moment this view was built; the deadlines below are the truth. */
  timerSeconds: number;
  clock: { readingEndsAt: number | null; answeringEndsAt: number | null };
  question: {
    questionId: string;
    orderIndex: number;
    number: number;
    localizations: Array<{ language: string; questionText: string; correctAnswer?: string }>;
    questionImages: any[];
    answerImages: any[];
  } | null;
  /** True once the room has been shown this question's answer and rulings. */
  revealed: boolean;
  players: LiveViewPlayer[];
  /** The viewer's own standing, when the viewer is playing. */
  me: {
    userId: string;
    isPlayer: boolean;
    answered: boolean;
    answerText: string | null;
    decision: string | null;
    scoreUser: number | null;
    scoreSystem: number | null;
    matchStatus: string | null;
  } | null;
  /** Host only: every answer, with who gave it. */
  answers?: LiveViewRawAnswer[];
  /** Host only: distinct answers, one decision each. */
  answerGroups?: AnswerGroup[];
  /** Host only: how many decisions are left and how many grouping saved. */
  judging?: { answers: number; groups: number; pendingGroups: number; saved: number };
  spectatorCount: number;
  onlineCount: number;
}

export function buildLiveView(raw: LiveViewRaw, audience: LiveViewAudience): LiveView {
  const isHost = maySeeAnswers(audience.role);
  const { phase, timerSeconds } = derivePhase(raw.now, raw.gameState);

  const myAnswer = audience.userId
    ? raw.answers.find((a) => a.userId === audience.userId)
    : undefined;
  const myParticipation = audience.userId
    ? raw.participants.find((p) => p.userId === audience.userId)
    : undefined;

  // The reveal of the rulings is the synchronised event: it is what decides
  // whether one player may see how another was judged. Seeing the correct
  // answer is a different question with its own rule, below — by the time
  // answering is over, nobody can gain from it any more.
  const revealed = Boolean(
    raw.question && raw.revealedQuestionId && raw.revealedQuestionId === raw.question.questionId,
  );

  // From common/answer-disclosure, not re-derived here: that module exists
  // because this question used to be answered separately by six endpoints,
  // four of them wrongly. The pushed-view rule is the stricter of the two it
  // offers — the reveal, rather than the clock running out — and the reason
  // is written there. The end-to-end match found the difference as a leak of
  // 128ms, and with a real 30-second question it is seconds.
  const maySeeAnswer = mayShowAnswerInLiveView({
    role: audience.role,
    tournamentStatus: raw.tournament.status,
    revealed,
  });

  const answeredUserIds = new Set(raw.answers.map((a) => a.userId));
  const decisionByUser = new Map(raw.answers.map((a) => [a.userId, a.judged ? a.decision ?? null : null]));

  const players: LiveViewPlayer[] = raw.participants.map((p) => ({
    userId: p.userId,
    nickname: p.nickname || 'Anonymous',
    countryCode: p.countryCode,
    flagCode: p.flagCode,
    scoreUser: p.scoreUser,
    scoreSystem: p.scoreSystem,
    matchStatus: p.matchStatus,
    answered: answeredUserIds.has(p.userId),
    // How somebody else was ruled on is the reveal's business. Before it,
    // "answered" is all anyone gets — which is what the avatars colour by.
    ...(revealed || isHost ? { decision: decisionByUser.get(p.userId) ?? null } : {}),
  }));

  const view: LiveView = {
    revision: raw.revision,
    serverNow: raw.now,
    audience: isHost ? 'host' : myParticipation ? 'player' : 'spectator',
    tournament: raw.tournament,
    progress: {
      total: raw.totalQuestions,
      asked: raw.askedQuestions,
      remaining: Math.max(0, raw.totalQuestions - raw.askedQuestions),
    },
    phase,
    timerSeconds,
    clock: {
      readingEndsAt: raw.gameState?.readingEndsAt ?? null,
      answeringEndsAt: raw.gameState?.answeringEndsAt ?? null,
    },
    question: raw.question
      ? {
          questionId: raw.question.questionId,
          orderIndex: raw.question.orderIndex,
          number: raw.askedQuestions,
          localizations: raw.question.localizations.map((l) => ({
            language: l.language,
            questionText: l.questionText,
            ...(maySeeAnswer ? { correctAnswer: l.correctAnswer } : {}),
          })),
          questionImages: raw.question.questionImages ?? [],
          // Pictures of the answer are the answer, which is how they were
          // missed by the one sanitiser that existed before.
          answerImages: maySeeAnswer ? raw.question.answerImages ?? [] : [],
        }
      : null,
    revealed,
    players,
    me:
      audience.userId && audience.userId !== 'anonymous'
        ? {
            userId: audience.userId,
            isPlayer: Boolean(myParticipation),
            answered: Boolean(myAnswer),
            // Their own text is theirs to see at any time. Their verdict is
            // not: being told early that you were right or wrong is being
            // told something about the answer while others are still thinking.
            answerText: myAnswer?.answerText ?? null,
            decision: revealed ? myAnswer?.decision ?? null : null,
            scoreUser: myParticipation?.scoreUser ?? null,
            scoreSystem: myParticipation?.scoreSystem ?? null,
            matchStatus: myParticipation?.matchStatus ?? null,
          }
        : null,
    spectatorCount: raw.spectatorCount,
    onlineCount: raw.onlineCount,
  };

  if (isHost) {
    view.answers = raw.answers;
    // While the question is open the order is frozen: answers are still
    // arriving, and a list that rearranges itself under the host's fingers
    // turns the judging shortcut into a hazard. See groupAnswers.
    view.answerGroups = groupAnswers(raw.answers, raw.references, {
      stableOrder: phase === 'reading' || phase === 'answering',
    });
    view.judging = judgingLoad(view.answerGroups);
  }

  return view;
}

/**
 * Whether two views differ in anything a screen would show.
 *
 * Used to decide whether pushing is worth it: the deadlines are absolute and
 * the client counts the seconds itself, so a view that differs only in
 * `serverNow`, `revision` and the derived `timerSeconds` is the same picture
 * and does not need sending. This is what replaces thirty timer ticks per
 * question with one message per actual change.
 */
export function sameLivePicture(a: LiveView | null, b: LiveView | null): boolean {
  if (!a || !b) return false;
  const strip = (v: LiveView) => {
    const { revision, serverNow, timerSeconds, ...rest } = v;
    return JSON.stringify(rest);
  };
  return strip(a) === strip(b);
}

/** The key answers are grouped by, re-exported so a screen can match a group. */
export { answerKey };
