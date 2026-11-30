/**
 * A whole match, written down: who answers what, and how the host rules.
 *
 * The six-question test next door checks the protocol — that an event reaches
 * every screen, that nobody sees an answer early, that a reveal happens once.
 * This is the other thing a match has that no test had: an end. Twenty-three
 * questions, eight players, points accumulating until somebody reaches twelve
 * and their match is over while the tournament goes on.
 *
 * The scenario is data rather than code so that what is being played can be
 * read in one screen, and so the expectations can stay invariants — a score
 * equals the rulings behind it, a reveal happens once per question — rather
 * than a second implementation of the scoring rules, which would mirror a bug
 * instead of catching it.
 */

/** What one player does with one question. */
export type PlayerMove =
  /** Types the reference answer exactly: accepted on the spot, by nobody. */
  | 'exact'
  /** Types the same wrong thing as everybody else on this move: one group. */
  | 'together'
  /** Types something only they would type. */
  | 'alone'
  /** Says nothing at all: the clock rules against them. */
  | 'silent';

export interface QuestionPlan {
  /** One move per player, by index. */
  moves: PlayerMove[];
  /** What the host does with the groups that are left: accept them or not. */
  hostAccepts: boolean;
}

export const PLAYERS = 8;

/**
 * Who wins, and how the rest get there.
 *
 * Player 0 answers exactly right every time, so they climb a point a
 * question and reach twelve — and a win — on the twelfth. Everybody else
 * gets a mixture: answers in groups the host accepts, answers the host
 * refuses, and silences. The point is not the arithmetic; it is that the
 * match contains early wins, early losses and questions where fewer and
 * fewer people are still playing.
 */
export const SCENARIO: QuestionPlan[] = Array.from({ length: 23 }, (_, q) => {
  const moves: PlayerMove[] = Array.from({ length: PLAYERS }, (_, p) => {
    if (p === 0) return 'exact';
    // A rotating pattern, so every question has a different shape and every
    // player meets every case. Nothing random: a match that plays
    // differently each run cannot be debugged from a log.
    switch ((p + q) % 4) {
      case 0:
        return 'together';
      case 1:
        return 'alone';
      case 2:
        return 'silent';
      default:
        return p % 2 === 0 ? 'together' : 'alone';
    }
  });

  // The host accepts the shared answer on two questions out of three, which
  // keeps several players climbing rather than all of them sinking.
  return { moves, hostAccepts: q % 3 !== 2 };
});

/** The text a player types for a move, given the question's reference answer. */
export function textFor(move: PlayerMove, reference: string, player: number): string | null {
  switch (move) {
    case 'exact':
      // Spelled differently on purpose: the matching rule is meant to see
      // through case and spacing, and this is where that is exercised at
      // scale rather than in isolation.
      return player % 2 === 0 ? reference.toLowerCase() : ` ${reference} `;
    case 'together':
      return 'общая догадка';
    case 'alone':
      return `догадка игрока ${player}`;
    case 'silent':
      return null;
  }
}
