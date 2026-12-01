import { AnswerForGrouping, groupAnswers, judgingLoad } from './answer-grouping';

const answer = (over: Partial<AnswerForGrouping> & { id: string }): AnswerForGrouping => ({
  userId: `u-${over.id}`,
  nickname: over.id,
  answerText: 'наполеон',
  judged: false,
  decision: null,
  reasonCode: null,
  ...over,
});

describe('groupAnswers', () => {
  it('puts every spelling of one answer in one group', () => {
    const groups = groupAnswers([
      answer({ id: 'a', answerText: 'Наполеон' }),
      answer({ id: 'b', answerText: 'наполеон ' }),
      answer({ id: 'c', answerText: 'НАПОЛЕОН!' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(3);
    expect(groups[0].answerIds).toEqual(['a', 'b', 'c']);
    expect(groups[0].authors.map((x) => x.nickname)).toEqual(['a', 'b', 'c']);
  });

  it('shows the host the first spelling, and keeps the others', () => {
    // The host reads one line; the variants are there for the case where the
    // difference matters after all and they want to look.
    const groups = groupAnswers([
      answer({ id: 'a', answerText: 'Пётр' }),
      answer({ id: 'b', answerText: 'петр' }),
      answer({ id: 'c', answerText: 'Пётр' }),
    ]);

    expect(groups[0].answerText).toBe('Пётр');
    expect(groups[0].variants).toEqual(['Пётр', 'петр']);
  });

  it('keeps different answers apart', () => {
    const groups = groupAnswers([
      answer({ id: 'a', answerText: 'Наполеон' }),
      answer({ id: 'b', answerText: 'Кутузов' }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it('marks the group that matches the question\'s reference answer', () => {
    const groups = groupAnswers(
      [answer({ id: 'a', answerText: 'наполеон' }), answer({ id: 'b', answerText: 'Бонапарт' })],
      ['Наполеон'],
    );

    expect(groups.find((g) => g.key === 'наполеон')!.matchesReference).toBe(true);
    expect(groups.find((g) => g.key === 'бонапарт')!.matchesReference).toBe(false);
  });

  it('carries the rulings already made, so they can be taken back', () => {
    // Without these the host's screen cannot undo anything: it has to call
    // the judging route again for an answer that already has a ruling, which
    // is refused. That is why "change decision" never worked.
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED', judgementId: 'j-a' }),
      answer({ id: 'b', judged: true, decision: 'ACCEPTED', judgementId: 'j-b' }),
      answer({ id: 'c' }),
    ]);
    expect(groups[0].judgementIds).toEqual(['j-a', 'j-b']);
  });

  it('offers only the unjudged answers for a group decision', () => {
    // The host ruled on one of them by hand before grouping existed, or
    // undid one. A group decision must not try to judge the same answer
    // twice — that throws.
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED' }),
      answer({ id: 'b' }),
      answer({ id: 'c' }),
    ]);

    expect(groups[0].answerIds).toEqual(['a', 'b', 'c']);
    expect(groups[0].pendingAnswerIds).toEqual(['b', 'c']);
    expect(groups[0].judged).toBe('partial');
  });

  it('reports one ruling for the whole group', () => {
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED' }),
      answer({ id: 'b', judged: true, decision: 'ACCEPTED' }),
    ]);
    expect(groups[0].judged).toBe('all');
    expect(groups[0].decision).toBe('ACCEPTED');
  });

  it('says so when identical answers were ruled both ways', () => {
    // Not hidden: it means two people who typed the same thing were scored
    // differently, which a player notices and the host cannot explain.
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED' }),
      answer({ id: 'b', judged: true, decision: 'REJECTED' }),
    ]);
    expect(groups[0].decision).toBe('MIXED');
  });

  it('marks a group that was accepted automatically', () => {
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED', reasonCode: 'EXACT_MATCH' }),
      answer({ id: 'b', judged: true, decision: 'ACCEPTED', reasonCode: 'EXACT_MATCH' }),
    ]);
    expect(groups[0].autoAccepted).toBe(true);
  });

  it('does not call a group automatic when a person ruled on part of it', () => {
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED', reasonCode: 'EXACT_MATCH' }),
      answer({ id: 'b', judged: true, decision: 'ACCEPTED', reasonCode: null }),
    ]);
    expect(groups[0].autoAccepted).toBe(false);
  });

  it('keeps the players who said nothing in their own group, last', () => {
    const groups = groupAnswers([
      answer({ id: 'a', answerText: '' }),
      answer({ id: 'b', answerText: 'Наполеон' }),
      answer({ id: 'c', answerText: '' }),
    ]);

    expect(groups[groups.length - 1].isEmpty).toBe(true);
    expect(groups[groups.length - 1].count).toBe(2);
    expect(groups[0].key).toBe('наполеон');
  });

  it('never matches an empty group against the reference answer', () => {
    // A question whose reference answer was left blank must not accept silence.
    const groups = groupAnswers([answer({ id: 'a', answerText: '' })], ['']);
    expect(groups[0].matchesReference).toBe(false);
  });

  it('puts what still needs a person first, then the biggest groups', () => {
    const groups = groupAnswers([
      answer({ id: 'a', answerText: 'Кутузов', judged: true, decision: 'REJECTED' }),
      answer({ id: 'b', answerText: 'Суворов' }),
      answer({ id: 'c', answerText: 'Наполеон' }),
      answer({ id: 'd', answerText: 'наполеон' }),
    ]);

    expect(groups.map((g) => g.key)).toEqual(['наполеон', 'суворов', 'кутузов']);
  });

  it('is empty for a question nobody has answered yet', () => {
    expect(groupAnswers([])).toEqual([]);
  });

  describe('while the question is still open', () => {
    /**
     * The hazard this guards against, in order of events:
     *
     *   1. Someone answers "Суворов". It is the only pending group, so it is
     *      first, and the host looks at it.
     *   2. A second player answers "Наполеон", joining the group that one
     *      player had already given — now a group of two.
     *   3. Sorted by size, that group jumps above "Суворов".
     *   4. The host presses 1, meaning the answer they were reading.
     *
     * With the sizes still moving, step 4 rules on the wrong group. The
     * shortcut is bound to "the first group still waiting", so the only way
     * the host's eye and the keyboard can agree is for the list to hold
     * still until the question is shut.
     */
    const stillArriving = [
      answer({ id: 'a', answerText: 'Наполеон' }),
      answer({ id: 'b', answerText: 'Суворов' }),
      answer({ id: 'c', answerText: 'наполеон' }),
    ];

    it('keeps the groups in the order they appeared', () => {
      const groups = groupAnswers(stillArriving, [], { stableOrder: true });
      expect(groups.map((g) => g.key)).toEqual(['наполеон', 'суворов']);
    });

    it('and sorts by size again once it is shut', () => {
      // Same answers, no stableOrder: the group of two comes first, which is
      // the right order for judging and the wrong one for a moving list.
      const groups = groupAnswers(stillArriving);
      expect(groups.map((g) => g.key)).toEqual(['наполеон', 'суворов']);

      // Ordered so that size, and only size, decides.
      const sized = [
        answer({ id: 'a', answerText: 'Суворов' }),
        answer({ id: 'b', answerText: 'Наполеон' }),
        answer({ id: 'c', answerText: 'наполеон' }),
      ];
      expect(groupAnswers(sized).map((g) => g.key)).toEqual(['наполеон', 'суворов']);
      expect(groupAnswers(sized, [], { stableOrder: true }).map((g) => g.key)).toEqual([
        'суворов',
        'наполеон',
      ]);
    });

    it('still sinks what has been settled, so repeated presses walk down', () => {
      // The part that must NOT be frozen: a group the host has just ruled on
      // has to get out of the way of the next one.
      const groups = groupAnswers(
        [
          answer({ id: 'a', answerText: 'Суворов', judged: true, decision: 'REJECTED' }),
          answer({ id: 'b', answerText: 'Наполеон' }),
        ],
        [],
        { stableOrder: true },
      );
      expect(groups.map((g) => g.key)).toEqual(['наполеон', 'суворов']);
    });

    it('still keeps the players who said nothing last', () => {
      const groups = groupAnswers(
        [
          answer({ id: 'a', answerText: '' }),
          answer({ id: 'b', answerText: 'Наполеон' }),
        ],
        [],
        { stableOrder: true },
      );
      expect(groups.map((g) => g.isEmpty)).toEqual([false, true]);
    });
  });
});

describe('judgingLoad', () => {
  it('counts the decisions saved, which is the whole point', () => {
    const groups = groupAnswers([
      answer({ id: 'a', answerText: 'Наполеон' }),
      answer({ id: 'b', answerText: 'наполеон' }),
      answer({ id: 'c', answerText: 'НАПОЛЕОН' }),
      answer({ id: 'd', answerText: 'Кутузов' }),
      answer({ id: 'e', answerText: '' }),
    ]);

    // Four answers worth ruling on, two distinct ones, so two decisions
    // instead of four. The silent player is not the host's work.
    expect(judgingLoad(groups)).toEqual({ answers: 4, groups: 2, pendingGroups: 2, saved: 2 });
  });

  it('counts nothing pending once everything is ruled on', () => {
    const groups = groupAnswers([
      answer({ id: 'a', judged: true, decision: 'ACCEPTED' }),
      answer({ id: 'b', judged: true, decision: 'ACCEPTED' }),
    ]);
    expect(judgingLoad(groups)).toEqual({ answers: 2, groups: 1, pendingGroups: 0, saved: 1 });
  });
});
