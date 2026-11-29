import {
  ANSWER_KEYS,
  containsAnswerKey,
  maySeeAnswers,
  mayRevealCorrectAnswer,
  redactAnswers,
} from './answer-disclosure';

/**
 * The rule that decides whether a correct answer may leave the API, and the
 * redactor that enforces it.
 *
 * These tests are written against the game, not against the code: a player who
 * answered first must not learn the answer while others are still thinking,
 * and a viewer must not learn it at all until the reveal. Each case below is
 * one of those sentences.
 */

describe('maySeeAnswers', () => {
  it.each(['ADMIN', 'SUPERADMIN', 'JUDGE'])('lets %s see answers', (role) => {
    expect(maySeeAnswers(role)).toBe(true);
  });

  it.each([['USER'], [''], [undefined], [null], ['admin'], ['Admin']])(
    'does not let %p see answers',
    (role) => {
      expect(maySeeAnswers(role as any)).toBe(false);
    },
  );

  // A lowercase role would be a plausible refactoring accident, and the
  // comparison is exact on purpose: a near-miss must deny, not allow.
  it('is case sensitive, and denies on a near miss', () => {
    expect(maySeeAnswers('superadmin')).toBe(false);
  });
});

describe('mayRevealCorrectAnswer', () => {
  it('reveals to the people running the game, whatever the phase', () => {
    expect(mayRevealCorrectAnswer({ role: 'ADMIN', phase: 'answering', tournamentStatus: 'LIVE' }))
      .toBe(true);
    expect(mayRevealCorrectAnswer({ role: 'JUDGE', phase: 'reading', tournamentStatus: 'LIVE' }))
      .toBe(true);
  });

  it('reveals once judging has started — the reveal everyone sees', () => {
    expect(mayRevealCorrectAnswer({ role: 'USER', phase: 'judging', tournamentStatus: 'LIVE' }))
      .toBe(true);
  });

  it('reveals to a player whose own answer has already been ruled on', () => {
    expect(
      mayRevealCorrectAnswer({
        role: 'USER',
        phase: 'answering',
        tournamentStatus: 'LIVE',
        viewerAnswerJudged: true,
      }),
    ).toBe(true);
  });

  it.each(['FINISHED', 'ARCHIVED', 'DRAFT', 'SCHEDULED'])(
    'reveals when the match is not running (%s)',
    (status) => {
      expect(mayRevealCorrectAnswer({ role: 'USER', tournamentStatus: status })).toBe(true);
    },
  );

  // The four cases that cost the game if they ever flip to true.
  it('hides it from a player who answered but has not been judged', () => {
    expect(
      mayRevealCorrectAnswer({
        role: 'USER',
        phase: 'answering',
        tournamentStatus: 'LIVE',
        viewerAnswerJudged: false,
      }),
    ).toBe(false);
  });

  it('hides it during the reading phase', () => {
    expect(mayRevealCorrectAnswer({ role: 'USER', phase: 'reading', tournamentStatus: 'LIVE' }))
      .toBe(false);
  });

  it('hides it from an anonymous viewer of a running match', () => {
    expect(mayRevealCorrectAnswer({ tournamentStatus: 'LIVE', phase: 'answering' })).toBe(false);
  });

  it('hides it when nothing is known about the context', () => {
    // No role, no phase, no status: the answer stays in.
    expect(mayRevealCorrectAnswer({})).toBe(false);
  });

  // A question having been launched is what `isUsed` records, and it was the
  // basis of the public vote-results leak. It must never be a reason by itself.
  it('does not treat a launched question as a reason to reveal', () => {
    expect(
      mayRevealCorrectAnswer({ role: 'USER', phase: 'answering', tournamentStatus: 'LIVE' }),
    ).toBe(false);
  });
});

describe('redactAnswers', () => {
  it('removes the column, the mapped name and the answer pictures', () => {
    const body = {
      questionText: 'Вопрос',
      correctAnswerLocalized: 'секрет',
      correctAnswer: 'секрет',
      answerImages: [{ url: 'https://example.invalid/answer.png' }],
    };
    expect(redactAnswers(body)).toEqual({ questionText: 'Вопрос' });
  });

  it('reaches answers nested inside a tournament response', () => {
    const body = {
      id: 't1',
      tournamentQuestions: [
        {
          orderIndex: 0,
          question: {
            localizations: [
              { language: 'ru', questionText: 'Вопрос', correctAnswerLocalized: 'секрет' },
              { language: 'en', questionText: 'Question', correctAnswerLocalized: 'secret' },
            ],
            answerImages: [{ url: 'x' }],
            questionImages: [{ url: 'keep' }],
          },
        },
      ],
    };
    const out: any = redactAnswers(body);
    expect(containsAnswerKey(out)).toBe(false);
    // What the page legitimately needs survives.
    expect(out.tournamentQuestions[0].question.localizations[0].questionText).toBe('Вопрос');
    expect(out.tournamentQuestions[0].question.questionImages).toEqual([{ url: 'keep' }]);
  });

  it('does not mutate what it was given', () => {
    const body = { question: { correctAnswer: 'секрет' } };
    redactAnswers(body);
    expect(body.question.correctAnswer).toBe('секрет');
  });

  it('keeps a Date a Date', () => {
    // Rebuilding an object from its enumerable keys turns a Date into {}.
    // Every response here carries timestamps, so this is not a nicety.
    const when = new Date('2026-11-29T08:00:00.000Z');
    const out: any = redactAnswers({ submittedAt: when, correctAnswer: 'секрет' });
    expect(out.submittedAt).toBeInstanceOf(Date);
    expect(out.submittedAt.toISOString()).toBe('2026-11-29T08:00:00.000Z');
    expect(out.correctAnswer).toBeUndefined();
  });

  it('passes through objects with a prototype of their own, untouched', () => {
    class Decimalish {
      constructor(public value: string) {}
      toFixed() {
        return this.value;
      }
    }
    const out: any = redactAnswers({ amount: new Decimalish('1.50') });
    expect(out.amount).toBeInstanceOf(Decimalish);
    expect(out.amount.toFixed()).toBe('1.50');
  });

  it.each([[null], [undefined], [0], [''], [false]])('survives %p', (value) => {
    expect(redactAnswers(value as any)).toEqual(value);
  });

  it('handles an array at the top level, which is what a list endpoint returns', () => {
    const out = redactAnswers([{ correctAnswer: 'a' }, { correctAnswer: 'b', keep: 1 }]);
    expect(out).toEqual([{}, { keep: 1 }]);
  });

  it('terminates on a structure that points at itself', () => {
    // Prisma never produces one; a hand-built response could, and a redactor
    // that hangs takes the API with it.
    const node: any = { correctAnswer: 'секрет' };
    node.self = node;
    expect(() => redactAnswers(node)).not.toThrow();
    expect(redactAnswers(node).correctAnswer).toBeUndefined();
  });
});

describe('containsAnswerKey', () => {
  it('is the property the integration tests assert', () => {
    expect(containsAnswerKey({ a: [{ b: { correctAnswer: 'x' } }] })).toBe(true);
    expect(containsAnswerKey({ a: [{ b: { questionText: 'x' } }] })).toBe(false);
  });

  // How a handler that decides for itself says "not yet": the field is there
  // in the shape and holds nothing. JSON drops the first; the rest are empty.
  it.each([[undefined], [null], ['']])('ignores correctAnswer: %p', (value) => {
    expect(containsAnswerKey({ correctAnswer: value })).toBe(false);
  });

  it('ignores an empty list of answer pictures', () => {
    expect(containsAnswerKey({ answerImages: [] })).toBe(false);
    expect(containsAnswerKey({ answerImages: [{ url: 'x' }] })).toBe(true);
  });

  it('covers every key the redactor removes', () => {
    for (const key of ANSWER_KEYS) {
      expect(containsAnswerKey({ [key]: 'value' })).toBe(true);
    }
  });
});
