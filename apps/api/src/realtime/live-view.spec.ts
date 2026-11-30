import { LiveViewRaw, buildLiveView, sameLivePicture } from './live-view';

/**
 * What each pair of eyes may see.
 *
 * These are the cases that are impossible to see in review and trivial to get
 * wrong: the same match, four audiences, and one rule about the answer. Asked
 * directly, without a database, because the question is the shape of the
 * answer and not the plumbing around it.
 */

const READING_ENDS = 20_000;
const ANSWERING_ENDS = 50_000;

function raw(over: Partial<LiveViewRaw> = {}): LiveViewRaw {
  return {
    now: 1_000,
    revision: 7,
    tournament: { id: 't1', title: 'Проверочный матч', type: 'WEEKLY', status: 'LIVE', startAt: null },
    totalQuestions: 23,
    askedQuestions: 3,
    gameState: {
      questionId: 'q1',
      readingEndsAt: READING_ENDS,
      answeringEndsAt: ANSWERING_ENDS,
      phase: 'reading',
    },
    question: {
      questionId: 'q1',
      orderIndex: 2,
      localizations: [
        { language: 'ru', questionText: 'Кто проиграл при Ватерлоо?', correctAnswer: 'Наполеон' },
      ],
      questionImages: [{ url: 'q.png' }],
      answerImages: [{ url: 'a.png' }],
    },
    participants: [
      { userId: 'u1', nickname: 'first', scoreUser: 2, scoreSystem: 1, matchStatus: 'PLAYING' },
      { userId: 'u2', nickname: 'second', scoreUser: 0, scoreSystem: 3, matchStatus: 'PLAYING' },
    ],
    answers: [
      { id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: false },
    ],
    references: ['Наполеон'],
    revealedQuestionId: null,
    spectatorCount: 4,
    onlineCount: 11,
    ...over,
  };
}

const host = { role: 'ADMIN', userId: 'admin-1' };
const player = { role: 'USER', userId: 'u2' };
const answeringPlayer = { role: 'USER', userId: 'u1' };
const spectator = { role: 'guest', userId: 'anonymous' };

describe('buildLiveView — the answer', () => {
  it('is given to the host at any time', () => {
    const view = buildLiveView(raw(), host);
    expect(view.question!.localizations[0].correctAnswer).toBe('Наполеон');
    expect(view.question!.answerImages).toHaveLength(1);
  });

  it('is withheld from a player while the question is being read', () => {
    const view = buildLiveView(raw(), player);
    expect(view.question!.localizations[0]).not.toHaveProperty('correctAnswer');
    // Pictures of the answer are the answer.
    expect(view.question!.answerImages).toEqual([]);
    expect(JSON.stringify(view)).not.toContain('Наполеон');
  });

  it('is withheld from a spectator while the question is being read', () => {
    const view = buildLiveView(raw(), spectator);
    expect(JSON.stringify(view)).not.toContain('Наполеон');
  });

  it('is given to everyone once answering is over', () => {
    // Nobody can answer any more, so nothing is left to gain — the canonical
    // rule in common/answer-disclosure, not a second opinion about it.
    const afterClock = raw({ now: ANSWERING_ENDS + 1 });
    expect(buildLiveView(afterClock, player).question!.localizations[0].correctAnswer).toBe('Наполеон');
    expect(buildLiveView(afterClock, spectator).question!.localizations[0].correctAnswer).toBe('Наполеон');
  });

  it('is given to a player whose own answer has already been ruled on', () => {
    // They typed it and it was accepted: they already know it. What this
    // must never do is hand it to somebody still thinking.
    const judged = raw({
      answers: [{ id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: true, decision: 'ACCEPTED' }],
    });
    expect(buildLiveView(judged, answeringPlayer).question!.localizations[0].correctAnswer).toBe('Наполеон');
    expect(JSON.stringify(buildLiveView(judged, player))).not.toContain('Наполеон');
  });

  it('is given once the match is over, which is the archive', () => {
    const finished = raw({ tournament: { ...raw().tournament, status: 'FINISHED' } });
    expect(buildLiveView(finished, player).question!.localizations[0].correctAnswer).toBe('Наполеон');
  });
});

describe('buildLiveView — other people', () => {
  it('shows who answered, and nothing about how they were judged', () => {
    const ruled = raw({
      answers: [{ id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: true, decision: 'ACCEPTED' }],
    });
    const view = buildLiveView(ruled, player);

    expect(view.players.find((p) => p.userId === 'u1')!.answered).toBe(true);
    expect(view.players.find((p) => p.userId === 'u1')).not.toHaveProperty('decision');
    expect(view.players.find((p) => p.userId === 'u2')!.answered).toBe(false);
  });

  it('shows the rulings once the reveal has happened', () => {
    const revealed = raw({
      revealedQuestionId: 'q1',
      answers: [{ id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: true, decision: 'ACCEPTED' }],
    });
    const view = buildLiveView(revealed, player);

    expect(view.revealed).toBe(true);
    expect(view.players.find((p) => p.userId === 'u1')!.decision).toBe('ACCEPTED');
  });

  it('shows the host the rulings without waiting for the reveal', () => {
    const ruled = raw({
      answers: [{ id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: true, decision: 'ACCEPTED' }],
    });
    expect(buildLiveView(ruled, host).players.find((p) => p.userId === 'u1')!.decision).toBe('ACCEPTED');
  });

  it('never carries another player\'s answer text to a player', () => {
    const view = buildLiveView(raw(), player);
    expect(JSON.stringify(view)).not.toContain('Наполеон');
    expect(view).not.toHaveProperty('answers');
    expect(view).not.toHaveProperty('answerGroups');
  });

  it('says the reveal has not happened for a different question', () => {
    // A stale reveal from the previous question must not open this one.
    const view = buildLiveView(raw({ revealedQuestionId: 'q0' }), player);
    expect(view.revealed).toBe(false);
  });
});

describe('buildLiveView — the viewer themselves', () => {
  it('gives a player their own answer back, without a verdict', () => {
    const judged = raw({
      answers: [{ id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: true, decision: 'ACCEPTED' }],
    });
    const me = buildLiveView(judged, answeringPlayer).me!;

    expect(me.isPlayer).toBe(true);
    expect(me.answered).toBe(true);
    expect(me.answerText).toBe('Наполеон');
    // Being told early that you were right is being told something about the
    // answer while the others are still thinking.
    expect(me.decision).toBeNull();
    expect(me.scoreUser).toBe(2);
  });

  it('gives a player their verdict once the reveal has happened', () => {
    const revealed = raw({
      revealedQuestionId: 'q1',
      answers: [{ id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: true, decision: 'ACCEPTED' }],
    });
    expect(buildLiveView(revealed, answeringPlayer).me!.decision).toBe('ACCEPTED');
  });

  it('has nothing to say about an anonymous spectator', () => {
    expect(buildLiveView(raw(), spectator).me).toBeNull();
  });

  it('knows a signed-in onlooker is not playing', () => {
    const me = buildLiveView(raw(), { role: 'USER', userId: 'nobody' }).me!;
    expect(me.isPlayer).toBe(false);
    expect(me.answered).toBe(false);
    expect(me.scoreUser).toBeNull();
  });
});

describe('buildLiveView — the host\'s own list', () => {
  it('groups the answers and counts what is left', () => {
    const several = raw({
      answers: [
        { id: 'a1', userId: 'u1', nickname: 'first', answerText: 'Наполеон', judged: false },
        { id: 'a2', userId: 'u2', nickname: 'second', answerText: 'наполеон!', judged: false },
      ],
    });
    const view = buildLiveView(several, host);

    expect(view.answerGroups).toHaveLength(1);
    expect(view.answerGroups![0].count).toBe(2);
    expect(view.answerGroups![0].matchesReference).toBe(true);
    expect(view.judging).toEqual({ answers: 2, groups: 1, pendingGroups: 1, saved: 1 });
  });

  it('is the same audience label whichever privileged role is looking', () => {
    expect(buildLiveView(raw(), { role: 'JUDGE', userId: 'j1' }).audience).toBe('host');
    expect(buildLiveView(raw(), { role: 'SUPERADMIN', userId: 's1' }).audience).toBe('host');
    expect(buildLiveView(raw(), player).audience).toBe('player');
    expect(buildLiveView(raw(), spectator).audience).toBe('spectator');
  });
});

describe('buildLiveView — the clock', () => {
  it('hands out absolute deadlines, which is what makes a client able to count', () => {
    const view = buildLiveView(raw(), player);
    expect(view.clock).toEqual({ readingEndsAt: READING_ENDS, answeringEndsAt: ANSWERING_ENDS });
    expect(view.serverNow).toBe(1_000);
  });

  it('derives the phase once, on the server', () => {
    expect(buildLiveView(raw({ now: 1_000 }), player).phase).toBe('reading');
    expect(buildLiveView(raw({ now: READING_ENDS }), player).phase).toBe('answering');
    expect(buildLiveView(raw({ now: ANSWERING_ENDS }), player).phase).toBe('judging');
    expect(buildLiveView(raw({ gameState: null, question: null }), player).phase).toBe('idle');
  });

  it('is idle, with no question and no deadlines, between questions', () => {
    const view = buildLiveView(raw({ gameState: null, question: null }), player);
    expect(view.question).toBeNull();
    expect(view.clock).toEqual({ readingEndsAt: null, answeringEndsAt: null });
    expect(view.timerSeconds).toBe(0);
  });

  it('counts the progress of the match', () => {
    expect(buildLiveView(raw(), player).progress).toEqual({ total: 23, asked: 3, remaining: 20 });
    expect(buildLiveView(raw(), player).question!.number).toBe(3);
  });
});

describe('sameLivePicture', () => {
  it('ignores the clock, which is why one message replaces thirty ticks', () => {
    const a = buildLiveView(raw({ now: 1_000, revision: 1 }), player);
    const b = buildLiveView(raw({ now: 5_000, revision: 2 }), player);
    expect(a.timerSeconds).not.toBe(b.timerSeconds);
    expect(sameLivePicture(a, b)).toBe(true);
  });

  it('notices anything a screen would show', () => {
    const before = buildLiveView(raw(), player);
    const after = buildLiveView(
      raw({ answers: [{ id: 'a1', userId: 'u1', answerText: 'Наполеон', judged: false }, { id: 'a2', userId: 'u2', answerText: 'Кутузов', judged: false }] }),
      player,
    );
    expect(sameLivePicture(before, after)).toBe(false);
  });

  it('notices the phase turning over even when nothing else moved', () => {
    const reading = buildLiveView(raw({ now: 1_000 }), player);
    const answering = buildLiveView(raw({ now: READING_ENDS + 1 }), player);
    expect(sameLivePicture(reading, answering)).toBe(false);
  });

  it('is false against nothing, so the first view is always sent', () => {
    expect(sameLivePicture(null, buildLiveView(raw(), player))).toBe(false);
  });
});
