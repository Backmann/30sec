import { answerKey, matchesReference } from './answer-matching';

/**
 * What the host should be looking at during a question.
 *
 * Today the host's screen is a list of players, and the host rules on each
 * one: eight players who typed the same word are eight decisions. The list
 * below is a list of *distinct answers* instead, each carrying who gave it,
 * so one decision settles the whole group. At eight players and 23 questions
 * that is the difference between 184 decisions in a match and roughly 50 —
 * and with automatic acceptance of exact matches on top of it, fewer still.
 *
 * It is a pure function so that the rule can be tested without a database,
 * and so that the same grouping can later feed the one server-side view model
 * that replaces four screens' worth of its own logic.
 */

export interface AnswerForGrouping {
  id: string;
  userId: string;
  nickname?: string | null;
  countryCode?: string | null;
  flagCode?: string | null;
  answerText: string;
  submittedAt?: Date | string | null;
  judged?: boolean;
  decision?: string | null;
  reasonCode?: string | null;
  judgementId?: string | null;
}

export interface AnswerGroup {
  /** The comparable form the group is built on. Stable, and safe to use as a React key. */
  key: string;
  /** The first spelling given, which is what the host reads. */
  answerText: string;
  /** Every distinct spelling in this group, first given first — "Пётр", "петр". */
  variants: string[];
  answerIds: string[];
  /** The answers in this group that nobody has ruled on yet: what a group decision applies to. */
  pendingAnswerIds: string[];
  /** The rulings already made in this group, which is what taking them back needs. */
  judgementIds: string[];
  authors: Array<{
    userId: string;
    nickname?: string | null;
    countryCode?: string | null;
    flagCode?: string | null;
  }>;
  count: number;
  /** True when the answer matches one of the question's reference answers exactly. */
  matchesReference: boolean;
  /** 'none' | 'partial' | 'all' — how much of this group has been ruled on. */
  judged: 'none' | 'partial' | 'all';
  /**
   * The ruling, where the group has one: ACCEPTED, REJECTED, or MIXED when
   * the same answer was ruled both ways. MIXED is worth showing rather than
   * hiding — it means two identical answers were scored differently, which is
   * the kind of thing a player notices and the host cannot explain.
   */
  decision: string | null;
  /** True when every ruling in this group was made automatically. */
  autoAccepted: boolean;
  /** The group of players who said nothing. Never judgeable as a group. */
  isEmpty: boolean;
}

/**
 * Groups identical answers, strongest-claim-on-the-host's-attention first.
 *
 * The order is deliberate: what still needs a person comes first, biggest
 * groups before small ones, and the players who said nothing come last —
 * they are settled by the clock, not by the host.
 *
 * `stableOrder` drops the "biggest first" part, and it exists for the window
 * in which answers are still arriving. Sorting by size is right once the
 * question is shut and the sizes are final; while it is open, every new
 * answer that joins an existing group changes that group's size and can lift
 * it past the one the host is looking at. With a keyboard shortcut bound to
 * "the first group still waiting", a list that rearranges itself under the
 * host's fingers is a wrong ruling waiting to happen — so while the question
 * is open the groups stay in the order they first appeared, and the host's
 * eye and the shortcut agree.
 *
 * Settled groups still sink, which is what makes repeated presses walk down
 * the list; only the size comparison is suspended.
 */
export function groupAnswers(
  answers: AnswerForGrouping[],
  references: unknown[] = [],
  opts: { autoReasonCode?: string; stableOrder?: boolean } = {},
): AnswerGroup[] {
  const autoReason = opts.autoReasonCode ?? 'EXACT_MATCH';
  const byKey = new Map<string, AnswerGroup & { firstSeen: number }>();

  answers.forEach((answer, index) => {
    const key = answerKey(answer.answerText);
    let group = byKey.get(key);

    if (!group) {
      group = {
        key,
        answerText: answer.answerText,
        variants: [],
        answerIds: [],
        pendingAnswerIds: [],
        judgementIds: [],
        authors: [],
        count: 0,
        matchesReference: key !== '' && matchesReference(answer.answerText, references),
        judged: 'none',
        decision: null,
        autoAccepted: false,
        isEmpty: key === '',
        firstSeen: index,
      };
      byKey.set(key, group);
    }

    group.answerIds.push(answer.id);
    if (!answer.judged) group.pendingAnswerIds.push(answer.id);
    if (answer.judgementId) group.judgementIds.push(answer.judgementId);
    group.authors.push({
      userId: answer.userId,
      nickname: answer.nickname,
      countryCode: answer.countryCode,
      flagCode: answer.flagCode,
    });
    group.count += 1;
    if (answer.answerText && !group.variants.includes(answer.answerText)) {
      group.variants.push(answer.answerText);
    }
  });

  const groups = [...byKey.values()].map((group) => {
    const judgedAnswers = answers.filter((a) => group.answerIds.includes(a.id) && a.judged);
    const decisions = new Set(judgedAnswers.map((a) => a.decision ?? null));

    group.judged =
      judgedAnswers.length === 0
        ? 'none'
        : judgedAnswers.length === group.count
          ? 'all'
          : 'partial';
    group.decision =
      decisions.size === 0 ? null : decisions.size === 1 ? [...decisions][0] : 'MIXED';
    group.autoAccepted =
      judgedAnswers.length > 0 && judgedAnswers.every((a) => a.reasonCode === autoReason);

    return group;
  });

  groups.sort((a, b) => {
    if (a.isEmpty !== b.isEmpty) return a.isEmpty ? 1 : -1;
    const aPending = a.pendingAnswerIds.length > 0;
    const bPending = b.pendingAnswerIds.length > 0;
    if (aPending !== bPending) return aPending ? -1 : 1;
    if (!opts.stableOrder && a.count !== b.count) return b.count - a.count;
    return a.firstSeen - b.firstSeen;
  });

  return groups.map(({ firstSeen, ...group }) => group);
}

/**
 * How many decisions the host is left with, and how many they were spared.
 *
 * Worth returning rather than leaving to the screen to work out: it is the
 * number the whole change is justified by, and it should be measurable from a
 * live match rather than estimated.
 */
export function judgingLoad(groups: AnswerGroup[]): {
  answers: number;
  groups: number;
  pendingGroups: number;
  saved: number;
} {
  const judgeable = groups.filter((g) => !g.isEmpty);
  const answers = judgeable.reduce((sum, g) => sum + g.count, 0);
  const pendingGroups = judgeable.filter((g) => g.pendingAnswerIds.length > 0).length;
  return {
    answers,
    groups: judgeable.length,
    pendingGroups,
    saved: Math.max(0, answers - judgeable.length),
  };
}
