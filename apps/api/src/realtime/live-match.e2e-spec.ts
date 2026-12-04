import { LiveApi, Watcher, asUser, startLiveApi, truncateAll } from '../../test/live-harness';
import { makeAdmin, makeUser } from '../../test/factories';
import { questionTimings } from '../common/game-rules';
import { sameLivePicture } from './live-view';

/**
 * A whole match, played against the real API by real clients.
 *
 * Everything here runs the way it runs in production: the Nest application
 * with its global pipeline, the websocket gateway, Redis-backed game state,
 * the server's own timers, and socket.io clients standing in for four
 * players, a spectator, a signed-in onlooker and the host's screen. Only the
 * clock is different — a question lasts 600ms instead of 50 seconds, through
 * READING_MS and ANSWERING_MS.
 *
 * What it is for. The live game is fed by two transports: the player's screen
 * listens on the socket, the host's screen polls GET /live-state, and neither
 * one feeds every screen. A bug in either is invisible on the other — the
 * server stays healthy, the unit tests stay green, and the people in the
 * match see different things. No test below this level can see that, because
 * no test below this level has two clients.
 */

jest.setTimeout(120_000);

const SENTINEL = (i: number) => `ВЕРНЫЙ-ОТВЕТ-${i}-7f3c91`;

/**
 * The pool is the real one — a tournament refuses to start without 23
 * questions — but only the first few are played: each one costs its reading
 * and answering window, and the protocol repeats identically after that.
 */
const POOL = 23;

interface Player {
  id: string;
  nickname: string;
  token: string;
  watcher: Watcher;
  http: ReturnType<typeof asUser>;
}

describe('a match, played end to end', () => {
  let api: LiveApi;
  let host: { token: string; http: ReturnType<typeof asUser>; watcher: Watcher };
  let players: Player[];
  let spectator: Watcher;
  /** Signed in, not playing, watching nothing in particular. */
  let onlooker: Watcher;
  let tournamentId: string;
  let questionIds: string[];

  beforeAll(async () => {
    api = await startLiveApi();
    await truncateAll(api.prisma);

    const { prisma, url } = api;

    // Seeded through the same factories the integration tests use: a profile
    // needs more than a nickname, and a player needs a stats row, and both
    // are the kind of thing that is wrong in exactly one place if every test
    // builds its own people.
    const adminUser = await makeAdmin(prisma, { nickname: 'host', emailVerifiedAt: new Date() });
    const hostToken = await api.tokenFor(adminUser.id, adminUser.email, 'ADMIN');

    const tournament = await prisma.tournament.create({
      data: {
        title: 'Проверочный матч',
        type: 'WEEKLY',
        status: 'SCHEDULED',
        createdBy: adminUser.id,
        startAt: new Date(),
      },
    });
    tournamentId = tournament.id;

    questionIds = [];
    for (let i = 0; i < POOL; i++) {
      const question = await prisma.question.create({
        data: {
          category: 'LOGIC',
          status: 'ACTIVE',
          createdBy: adminUser.id,
          localizations: {
            create: {
              language: 'ru',
              questionText: `Вопрос номер ${i + 1}`,
              correctAnswerLocalized: SENTINEL(i + 1),
            },
          },
        },
      });
      await prisma.tournamentQuestion.create({
        data: { tournamentId, questionId: question.id, orderIndex: i, isUsed: false },
      });
      questionIds.push(question.id);
    }

    players = [];
    for (const nickname of ['first', 'second', 'third', 'fourth']) {
      const user = await makeUser(prisma, { nickname, emailVerifiedAt: new Date() });
      // APPROVED, not PLAYING: starting a tournament refuses to run without
      // an approved participant, and promotes them itself. Seeding the state
      // the start produces would skip the thing being tested.
      await prisma.tournamentParticipant.create({
        data: { userId: user.id, tournamentId, matchStatus: 'APPROVED' },
      });
      const token = await api.tokenFor(user.id, user.email, 'USER');
      players.push({
        id: user.id,
        nickname,
        token,
        http: asUser(url, token),
        watcher: await Watcher.connect(url, nickname, token),
      });
    }

    const onlookerUser = await makeUser(prisma, { nickname: 'onlooker', emailVerifiedAt: new Date() });
    const onlookerToken = await api.tokenFor(onlookerUser.id, onlookerUser.email, 'USER');

    host = {
      token: hostToken,
      http: asUser(url, hostToken),
      watcher: await Watcher.connect(url, 'host', hostToken),
    };
    spectator = await Watcher.connect(url, 'spectator');
    onlooker = await Watcher.connect(url, 'onlooker', onlookerToken);

    for (const p of players) p.watcher.joinTournament(tournamentId);
    spectator.joinTournament(tournamentId);
    onlooker.joinTournament(tournamentId);
    host.watcher.joinTournament(tournamentId);
    host.watcher.joinAdmin(tournamentId);
    await new Promise((r) => setTimeout(r, 200));

    const started = await host.http.post(`/tournaments/${tournamentId}/start`);
    expect(started.status).toBeLessThan(300);
  });

  afterAll(async () => {
    for (const p of players ?? []) p.watcher.disconnect();
    spectator?.disconnect();
    onlooker?.disconnect();
    host?.watcher.disconnect();
    await api?.stop();
  });

  /** Launch, let everyone answer, let the host rule, wait for the reveal. */
  async function playQuestion(index: number, opts: { someoneStaysSilent?: boolean } = {}) {
    const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
    expect(launched.status).toBeLessThan(300);

    // After the Nth launch every screen must be on its Nth question — the
    // number is the assertion.
    await Promise.all(players.map((p) => p.watcher.waitForCount('question_started', index + 1)));

    const answering = opts.someoneStaysSilent ? players.slice(0, -1) : players;
    const { readingMs } = questionTimings();

    for (const [i, p] of answering.entries()) {
      // The first player answers while the question is still being read —
      // allowed on purpose, and worth a point of its own. Everybody else
      // waits for the clock to start, which is what makes the two cases
      // distinguishable at all.
      if (i === 1) await new Promise((r) => setTimeout(r, readingMs + 50));
      // Nobody types the sentinel. If a player's own answer were the correct
      // one, the API would echo it back to them before the reveal — their own
      // text, quite properly — and the leak check below could not tell that
      // apart from the answer escaping.
      const sent = await p.http.post('/answers/submit', {
        tournamentId,
        questionId: questionIds[index],
        answerText: `догадка ${p.nickname}`,
      });
      expect(sent.status).toBeLessThan(300);
    }

    // The host judges from the screen they actually use. The first player is
    // ruled correct every time, so the scores are predictable.
    const state = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    expect(state.status).toBe(200);
    for (const answer of state.body.currentAnswers) {
      const decision = answer.userId === players[0].id ? 'ACCEPTED' : 'REJECTED';
      const ruled = await host.http.post('/judgements', { answerId: answer.id, decision });
      expect(ruled.status).toBeLessThan(300);
    }

    await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', index + 1)));
    return state.body;
  }

  it('reaches every screen when the host launches a question', async () => {
    await playQuestion(0);

    for (const p of players) {
      expect(p.watcher.all('question_started')).toHaveLength(1);
      expect(p.watcher.first('question_started')!.payload.localizations[0].questionText).toBe(
        'Вопрос номер 1',
      );
    }
    expect(spectator.all('question_started')).toHaveLength(1);
  });

  it('never shows the answer to anyone before the reveal', async () => {
    // The property, over the wire, for every screen: the moment the sentinel
    // first appears in what a client was sent is never earlier than the
    // moment that client was told the question is revealed.
    for (const watcher of [...players.map((p) => p.watcher), spectator, onlooker]) {
      const leak = watcher.seen.find((e) => JSON.stringify(e.payload ?? '').includes(SENTINEL(1)));
      const reveal = watcher.first('judgements_revealed');
      if (!leak) continue;
      expect(reveal).toBeDefined();
      expect(leak.at).toBeGreaterThanOrEqual(reveal!.at);
    }
  });

  it('never shows one player another player\'s answer before the reveal', async () => {
    // One signed-in account could read everybody's answers mid-question
    // through game-state until yesterday. This is the same question asked of
    // the socket: the onlooker is signed in, in the room, and playing nothing.
    const before = onlooker.seen.filter((e) => e.name !== 'judgements_revealed');
    const transcript = JSON.stringify(before);
    for (const p of players.slice(1)) {
      expect(transcript).not.toContain(`догадка ${p.nickname}`);
    }
  });

  it('ends the question the moment the answer is revealed', async () => {
    // All four were judged inside the answering window, so the reveal came
    // early — and a question that has shown its answer is over. Until this
    // was fixed the clock kept running underneath it: players watched a
    // countdown tick away below an answer they had already been given, the
    // lock arrived after the reveal rather than before it, and the host was
    // refused the next question for the rest of a window with nothing left in
    // it. The assertion is the order, which is the same order the clock path
    // has always produced.
    for (const p of players) {
      const reveal = p.watcher.first('judgements_revealed');
      const locked = p.watcher.first('question_locked');
      expect(reveal).toBeDefined();
      expect(locked).toBeDefined();
      expect(locked!.at).toBeLessThanOrEqual(reveal!.at);
      expect(p.watcher.all('timer_tick').filter((e) => e.at > reveal!.at)).toHaveLength(0);
      expect(p.watcher.all('phase_changed').filter((e) => e.at > reveal!.at)).toHaveLength(0);
    }
  });

  it('reveals, to each player, the verdict their own screen needs', async () => {
    // The player's screen builds its panel — "correct" or "not this time",
    // the right answer, the new score — out of this payload: their own entry,
    // found by user id. It had been reading `judgement_made` instead, which
    // goes to the host's room alone and so never reaches a player at all, and
    // the panel simply never appeared while the score moved anyway.
    //
    // This is the contract that fix depends on, asserted from the outside:
    // every active player gets an entry of their own, with a decision, a
    // score and the answer.
    for (const p of players) {
      const reveal = p.watcher.first('judgements_revealed')!.payload;
      expect(reveal.correctAnswer).toBe(SENTINEL(1));

      const mine = reveal.judgements.find((j: any) => j.userId === p.id);
      expect(mine).toBeDefined();
      expect(['ACCEPTED', 'REJECTED']).toContain(mine.decision);
      expect(typeof mine.scoreUser).toBe('number');
      expect(typeof mine.scoreSystem).toBe('number');
      expect(mine.matchStatus).toBeTruthy();
    }

    // And everybody's entry is in everybody's copy: the reveal is one event
    // to the room, not a private message each.
    const seenByFirst = players[0].watcher.first('judgements_revealed')!.payload;
    expect(seenByFirst.judgements).toHaveLength(players.length);
  });

  it('agrees with the host\'s screen about the phase', async () => {
    // The two transports, compared directly. The host polls; the players are
    // pushed to. If these ever disagree, people in the same match see
    // different games.
    const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
    expect(launched.status).toBeLessThan(300);
    await Promise.all(players.map((p) => p.watcher.waitForCount('question_started', 2)));

    const seenByHost = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    const seenByPlayer = await players[0].http.get(`/tournaments/${tournamentId}/game-state`);

    expect(seenByHost.body.phase).toBe(seenByPlayer.body.phase);
    expect(seenByHost.body.currentQuestion.questionId).toBe(questionIds[1]);
    expect(seenByPlayer.body.currentQuestion.questionId).toBe(questionIds[1]);

    // Let this one run out on its own, with nobody answering: the deadline
    // must close the question and release the reveal by itself.
    await Promise.all(players.map((p) => p.watcher.waitForCount('question_locked', 2)));
    await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', 2)));
  });

  it('rules against everyone who said nothing, once the clock runs out', async () => {
    const answers = await api.prisma.answer.findMany({
      where: { tournamentId, questionId: questionIds[1] },
      include: { judgement: true },
    });
    expect(answers).toHaveLength(players.length);
    for (const a of answers) {
      expect(a.answerText).toBe('');
      expect(a.judgement?.decision).toBe('REJECTED');
      expect(a.judgement?.reasonCode).toBe('NO_ANSWER');
    }
  });

  it('records an answer given while the question was still being read', async () => {
    const early = await api.prisma.answer.findFirst({
      where: { tournamentId, questionId: questionIds[0], userId: players[0].id },
    });
    expect(early?.answeredDuringReading).toBe(true);

    const later = await api.prisma.answer.findFirst({
      where: { tournamentId, questionId: questionIds[0], userId: players[1].id },
    });
    expect(later?.answeredDuringReading).toBe(false);
  });

  it('reveals once per question, to everyone, in the same order', async () => {
    await playQuestion(2);
    await playQuestion(3, { someoneStaysSilent: true });

    for (const p of players) {
      expect(p.watcher.all('judgements_revealed')).toHaveLength(4);
    }
    expect(spectator.all('judgements_revealed')).toHaveLength(4);
  });

  it('keeps every score equal to the rulings behind it', async () => {
    // The invariant worth having: a score is not a number somebody maintains,
    // it is a count of accepted answers. Asserted against the real rows after
    // a real match rather than against a stub.
    const participants = await api.prisma.tournamentParticipant.findMany({
      where: { tournamentId },
    });
    expect(participants).toHaveLength(players.length);

    for (const participant of participants) {
      const judged = await api.prisma.judgement.findMany({
        where: { answer: { tournamentId, userId: participant.userId } },
        select: { decision: true },
      });
      const accepted = judged.filter((j) => j.decision === 'ACCEPTED').length;
      const rejected = judged.length - accepted;

      expect(participant.currentScoreUser).toBe(accepted);
      expect(participant.currentScoreSystem).toBe(rejected);
    }
  });

  it('tells a screen that joins mid-question where the question already is', async () => {
    const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
    expect(launched.status).toBeLessThan(300);
    await players[0].watcher.waitForCount('question_started', 5);

    const latecomer = await Watcher.connect(api.url, 'latecomer');
    latecomer.joinTournament(tournamentId);
    const restored = await latecomer.waitForCount('game_state_restore', 1);

    expect(restored.payload.questionId).toBe(questionIds[4]);
    expect(['reading', 'answering', 'locked']).toContain(restored.payload.phase);
    // And the restore carries the question without carrying the answer.
    expect(JSON.stringify(restored.payload)).not.toContain(SENTINEL(5));

    latecomer.disconnect();

    // Nobody answered this one either, so leave it the way the previous case
    // left its question: closed by its own clock, with the reveal out.
    await Promise.all(players.map((p) => p.watcher.waitForCount('question_locked', 5)));
    await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', 5)));
  });

  it('refuses to launch a question over one that is still open', async () => {
    // How this was found: an earlier version of the case above failed before
    // its waits, so the next case launched while that question was still
    // running. The reveal never came and nothing said why — the pending
    // buffer had been wiped and the timers re-armed under it. One impatient
    // click does the same thing in a live match.
    //
    // A longer answering window for this one question. Everywhere else 600ms
    // is plenty, but here the thing being measured is a second click arriving
    // while the first question is open, and a question that ends between the
    // two requests would turn a real refusal into a passing launch.
    const previousWindow = process.env.ANSWERING_MS;
    process.env.ANSWERING_MS = '4000';
    try {
      const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
      expect(launched.status).toBeLessThan(300);
      await Promise.all(players.map((p) => p.watcher.waitForCount('question_started', 6)));

      const again = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
      expect(again.status).toBe(400);
      expect(JSON.stringify(again.body)).toContain('ещё идёт');

      // The question underneath is untouched: it still closes itself and still
      // reveals, as if nobody had clicked.
      await Promise.all(players.map((p) => p.watcher.waitForCount('question_locked', 6)));
      await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', 6)));

      // Six questions, six locks, six reveals — no more. Both ways a question
      // can end now go through the same closing step, and this is what says
      // it only ever fires once per question.
      for (const p of players) {
        expect(p.watcher.all('question_locked')).toHaveLength(6);
        expect(p.watcher.all('judgements_revealed')).toHaveLength(6);
      }
    } finally {
      process.env.ANSWERING_MS = previousWindow;
    }

    // And once it is over, the next one launches normally.
    const next = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
    expect(next.status).toBeLessThan(300);
    await Promise.all(players.map((p) => p.watcher.waitForCount('question_started', 7)));
  });

  /** The automatic acceptance from the seventh question, found by its reason. */
  async function exactMatchJudgement() {
    const all = await host.http.get(`/judgements/tournament/${tournamentId}`);
    expect(all.status).toBe(200);
    return all.body.find((j: any) => j.reasonCode === 'EXACT_MATCH');
  }

  it('accepts an exact match by itself and groups what is left for the host', async () => {
    // The seventh question is open, launched by the case above. Four players,
    // three distinct answers: one typed the reference answer exactly, two
    // typed the same thing with different spelling, one was wrong.
    const [exact, spellingA, spellingB, wrong] = players;
    const questionId = questionIds[6];
    const send = (p: Player, answerText: string) =>
      p.http.post('/answers/submit', { tournamentId, questionId, answerText });

    expect((await send(exact, `  ${SENTINEL(7).toLowerCase()} `)).status).toBeLessThan(300);
    expect((await send(spellingA, 'Пётр Первый')).status).toBeLessThan(300);
    expect((await send(spellingB, 'петр  первый!')).status).toBeLessThan(300);
    expect((await send(wrong, 'Кутузов')).status).toBeLessThan(300);

    const state = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    expect(state.status).toBe(200);
    const groups: any[] = state.body.answerGroups;

    // Four answers, three decisions — and one of the three has already been
    // made without anybody.
    expect(groups).toHaveLength(3);
    expect(state.body.judging).toMatchObject({ answers: 4, groups: 3, saved: 1 });

    const matched = groups.find((g) => g.matchesReference);
    expect(matched).toBeDefined();
    expect(matched.judged).toBe('all');
    expect(matched.decision).toBe('ACCEPTED');
    expect(matched.autoAccepted).toBe(true);
    expect(matched.pendingAnswerIds).toEqual([]);

    // The player who guessed right is told nothing. This is the whole reason
    // automatic acceptance is safe: it happens in the host's room, and the
    // answer still waits for the synchronised reveal.
    //
    // For that player the check is on the question and not on everything
    // they were sent, because the one thing that does come back to them is
    // their own answer text — which happens to be the correct answer, since
    // they typed it. A blunter check cannot tell that from a leak.
    const theirView = exact.watcher.last('live_view')?.payload;
    expect(theirView?.question?.localizations?.[0]?.correctAnswer).toBeUndefined();
    expect(theirView?.question?.answerImages).toEqual([]);
    expect(theirView?.revealed).toBe(false);
    expect(spellingA.watcher.transcript()).not.toContain(SENTINEL(7));
    expect(spellingB.watcher.transcript()).not.toContain(SENTINEL(7));
    expect(spectator.transcript()).not.toContain(SENTINEL(7));

    // Case, a double space, ё and a trailing "!" are not different answers.
    const spelled = groups.find((g) => g.key === 'петр первый');
    expect(spelled).toBeDefined();
    expect(spelled.count).toBe(2);
    expect(spelled.variants).toEqual(['Пётр Первый', 'петр  первый!']);
    expect(spelled.pendingAnswerIds).toHaveLength(2);
    expect(spelled.matchesReference).toBe(false);

    // One decision for both of them.
    const ruled = await host.http.post('/judgements/group', {
      answerIds: spelled.pendingAnswerIds,
      decision: 'ACCEPTED',
    });
    expect(ruled.status).toBeLessThan(300);
    expect(ruled.body.decided).toHaveLength(2);
    expect(ruled.body.failed).toEqual([]);

    // Ruling on a group that is already settled is refused rather than
    // silently scoring the same answer twice.
    const again = await host.http.post('/judgements/group', {
      answerIds: spelled.pendingAnswerIds,
      decision: 'ACCEPTED',
    });
    expect(again.status).toBe(400);

    const wrongGroup = groups.find((g) => g.key === 'кутузов');
    expect(
      (
        await host.http.post('/judgements/group', {
          answerIds: wrongGroup.pendingAnswerIds,
          decision: 'REJECTED',
        })
      ).status,
    ).toBeLessThan(300);

    // Everyone has been ruled on, so the question reveals itself.
    await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', 7)));
  });

  it('records the automatic acceptance as automatic, under the host', async () => {
    const auto = await exactMatchJudgement();
    expect(auto).toBeDefined();
    expect(auto.decision).toBe('ACCEPTED');
    // Under the tournament's host, the same choice the automatic rejections
    // make — a player named as their own judge reads in the audit trail as if
    // they had ruled on themselves.
    expect(auto.judgeId).not.toBe(players[0].id);
    expect(auto.answer.userId).toBe(players[0].id);
  });

  it('lets the host undo an automatic acceptance', async () => {
    // The safety net that makes automatic acceptance safe to switch on: a
    // wrong one is visible, labelled, and taken back with one click.
    const auto = await exactMatchJudgement();
    const before = await api.prisma.tournamentParticipant.findFirst({
      where: { tournamentId, userId: players[0].id },
    });

    const undone = await host.http.del(`/judgements/${auto.id}/undo`);
    expect(undone.status).toBeLessThan(300);

    const after = await api.prisma.tournamentParticipant.findFirst({
      where: { tournamentId, userId: players[0].id },
    });
    expect(after!.currentScoreUser).toBe(before!.currentScoreUser - 1);

    // And the answer is the host's work again.
    const state = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    const matched = state.body.answerGroups.find((g: any) => g.matchesReference);
    expect(matched.judged).toBe('none');
    expect(matched.pendingAnswerIds).toHaveLength(1);
  });

  it('learns an answer from the host and applies it to the next player', async () => {
    // The whole loop of "засчитать и запомнить", in one question, exactly the
    // way it happens in a match: three players give an answer the reference
    // does not know, the host accepts the group and tells the question to
    // remember it, and the fourth player — who types the same thing a moment
    // later — is accepted without anybody.
    const questionId = questionIds[7];
    const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
    expect(launched.status).toBeLessThan(300);
    await Promise.all(players.map((p) => p.watcher.waitForCount('question_started', 8)));

    const early = players.slice(0, 3);
    const spellings = ['Бонапарт', 'бонапарт', 'Бонапарт!'];
    for (const [i, p] of early.entries()) {
      expect(
        (await p.http.post('/answers/submit', { tournamentId, questionId, answerText: spellings[i] })).status,
      ).toBeLessThan(300);
    }

    const before = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    const group = before.body.answerGroups.find((g: any) => g.key === 'бонапарт');
    expect(group).toBeDefined();
    expect(group.count).toBe(3);
    // Not the reference answer, which is the only reason this is the host's
    // decision at all.
    expect(group.matchesReference).toBe(false);

    const ruled = await host.http.post('/judgements/group', {
      answerIds: group.pendingAnswerIds,
      decision: 'ACCEPTED',
      remember: true,
      language: 'ru',
    });
    expect(ruled.status).toBeLessThan(300);
    expect(ruled.body.decided).toHaveLength(3);
    expect(ruled.body.remembered).toMatchObject({ created: true });

    const stored = await api.prisma.answerVariant.findMany({ where: { questionId } });
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('Бонапарт');
    expect(stored[0].normalized).toBe('бонапарт');

    // The fourth player, typing it differently again — and nobody has to
    // decide a second time.
    expect(
      (await players[3].http.post('/answers/submit', { tournamentId, questionId, answerText: ' БОНАПАРТ ' })).status,
    ).toBeLessThan(300);

    const after = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    const settled = after.body.answerGroups.find((g: any) => g.key === 'бонапарт');
    expect(settled.count).toBe(4);
    expect(settled.judged).toBe('all');
    expect(settled.decision).toBe('ACCEPTED');
    // And the screen now calls it a match, because the question knows it.
    expect(settled.matchesReference).toBe(true);

    const latest = after.body.currentAnswers.find((a: any) => a.userId === players[3].id);
    expect(latest.reasonCode).toBe('EXACT_MATCH');

    // Everyone judged, so the question reveals itself.
    await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', 8)));
  });

  it('keeps the remembered answers away from the players', async () => {
    // The list of variants is the correct answer, spelled several ways. A
    // player able to read it could read every answer of every question they
    // have ever been asked.
    const asPlayer = await players[0].http.get(`/answer-variants/question/${questionIds[7]}`);
    expect(asPlayer.status).toBe(403);
    expect(JSON.stringify(asPlayer.body)).not.toContain('Бонапарт');

    const asHost = await host.http.get(`/answer-variants/question/${questionIds[7]}`);
    expect(asHost.status).toBe(200);
    expect(asHost.body).toHaveLength(1);
  });

  it('describes the match once, and the same way, to every screen', async () => {
    // The bug class this is for: the host's screen is fed by a poll, the
    // player's by a socket, and neither path feeds every screen — so a fault
    // in either shows up on some screens and not others while the server
    // stays healthy and the unit tests stay green. With one view model there
    // is one object to compare, and this compares it: what arrived over the
    // socket against what the route returns, for the same viewer, at the same
    // moment in the same question.
    //
    // A wider answering window, so the question cannot turn over between the
    // push and the poll and make two correct pictures look different.
    const previousWindow = process.env.ANSWERING_MS;
    process.env.ANSWERING_MS = '4000';
    try {
      // Imported here rather than at the top of the file: the gateway reads
      // APP_URL in its decorator, which runs at import time, and the harness
      // sets the environment before it loads the application.
      const { GameGateway } = await import('./game.gateway');
      const { LiveViewService } = await import('./live-view.service');
      const gateway = api.app.get(GameGateway);
      const liveView = api.app.get(LiveViewService);

      // Everybody in the room has to be an audience. If this is ever empty,
      // nothing is pushed to anybody and every screen quietly keeps showing
      // whatever it last knew — which is the failure this whole view model
      // exists to make impossible.
      const audiences = gateway.liveAudiences(tournamentId);
      expect(audiences.length).toBeGreaterThan(0);
      expect(audiences.some((a: any) => a.role === 'ADMIN')).toBe(true);

      // Awaited, not fired and forgotten: in the application a failed push
      // must not break a match, so it is caught and logged — and a log is
      // exactly where this would hide. Here it is a failed test.
      await liveView.push(tournamentId);

      const questionId = questionIds[8];
      const baseline = players.map((p) => p.watcher.all('live_view').length);
      const hostBaseline = host.watcher.all('live_view').length;
      const spectatorBaseline = spectator.all('live_view').length;

      const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
      expect(launched.status).toBeLessThan(300);
      await Promise.all(players.map((p) => p.watcher.waitForCount('question_started', 9)));

      // Every screen in the room is sent the new picture, not just the ones
      // that happen to be listening for the right event.
      await Promise.all(
        players.map((p, i) => p.watcher.waitForCount('live_view', baseline[i] + 1)),
      );
      await host.watcher.waitForCount('live_view', hostBaseline + 1);
      await spectator.waitForCount('live_view', spectatorBaseline + 1);

      const pushed = players[0].watcher.last('live_view')!.payload;
      const polled = await players[0].http.get(`/tournaments/${tournamentId}/view`);
      expect(polled.status).toBe(200);

      // The assertion the whole change exists for.
      expect(sameLivePicture(pushed, polled.body)).toBe(true);
      expect(pushed.question.questionId).toBe(questionId);
      expect(['reading', 'answering']).toContain(pushed.phase);

      // Absolute deadlines, so the client counts the seconds itself — which
      // is what replaces thirty timer ticks a question with one message.
      expect(pushed.clock.readingEndsAt).toBeGreaterThan(0);
      expect(pushed.clock.answeringEndsAt).toBeGreaterThan(pushed.clock.readingEndsAt);
      expect(typeof pushed.serverNow).toBe('number');

      // A player's view carries no answer and nobody else's answers.
      expect(JSON.stringify(pushed)).not.toContain(SENTINEL(9));
      expect(pushed.answers).toBeUndefined();
      expect(pushed.answerGroups).toBeUndefined();
      expect(pushed.revealed).toBe(false);
      expect(pushed.me.isPlayer).toBe(true);
      expect(pushed.me.answered).toBe(false);
      expect(pushed.audience).toBe('player');

      // The host's view of the same moment: the same question and phase, plus
      // the things only the host may have.
      const hostView = host.watcher.last('live_view')!.payload;
      expect(hostView.audience).toBe('host');
      expect(hostView.question.questionId).toBe(pushed.question.questionId);
      expect(hostView.question.localizations[0].correctAnswer).toBe(SENTINEL(9));
      expect(Array.isArray(hostView.answerGroups)).toBe(true);
      expect(hostView.judging).toBeDefined();

      // A spectator with no account: no answer, no answers, nobody's own
      // standing to report.
      const spectatorView = spectator.last('live_view')!.payload;
      expect(spectatorView.audience).toBe('spectator');
      expect(spectatorView.me).toBeNull();
      expect(JSON.stringify(spectatorView)).not.toContain(SENTINEL(9));

      // An answer is a change to the picture, so it is pushed.
      const answerBaseline = host.watcher.all('live_view').length;
      expect(
        (await players[1].http.post('/answers/submit', { tournamentId, questionId, answerText: 'догадка' })).status,
      ).toBeLessThan(300);
      await host.watcher.waitForCount('live_view', answerBaseline + 1);
      const afterAnswer = host.watcher.last('live_view')!.payload;
      expect(afterAnswer.players.find((p: any) => p.userId === players[1].id).answered).toBe(true);
      expect(afterAnswer.revision).toBeGreaterThan(hostView.revision);

      // And the player who answered still learns nothing about it.
      const theirs = await players[1].http.get(`/tournaments/${tournamentId}/view`);
      expect(theirs.body.me.answered).toBe(true);
      expect(theirs.body.me.decision).toBeNull();
      expect(JSON.stringify(theirs.body)).not.toContain(SENTINEL(9));

      // Let the clock close it, which reveals to everyone.
      await Promise.all(players.map((p) => p.watcher.waitForCount('question_locked', 9)));
      await Promise.all(players.map((p) => p.watcher.waitForCount('judgements_revealed', 9)));
    } finally {
      process.env.ANSWERING_MS = previousWindow;
    }
  });

  it('says the reveal has happened, to a screen that asks afterwards', async () => {
    const view = await players[0].http.get(`/tournaments/${tournamentId}/view`);
    expect(view.status).toBe(200);
    expect(view.body.revealed).toBe(true);
    // Answering is over, so the answer is nobody's advantage any more.
    expect(view.body.question.localizations[0].correctAnswer).toBe(SENTINEL(9));
    // And the rulings behind everyone's score are visible, which is what the
    // reveal is.
    expect(view.body.players.every((p: any) => p.decision !== undefined)).toBe(true);
    expect(view.body.me.decision).toBe('REJECTED');
  });
  // ─── Ведущий закрывает вопрос, не дожидаясь часов ───────────────────────
  //
  // Единственный тест, который может это проверить: нужен настоящий молчащий
  // игрок, настоящие часы и настоящее раскрытие по сокету. Поставлен в самый
  // конец набора нарочно — он играет ещё один вопрос, а счёт здесь
  // накапливается (у 'first' к этому месту 9 своих очков, у остальных 9
  // системе, порог 12).
  it('closes the question the moment the host says so, with somebody still silent', async () => {
    // Окно ответов тут нарочно длинное, как в двух тестах выше.
    //
    // По умолчанию стенд даёт 400 мс, а тикающий интервал смотрит на часы раз
    // в секунду — то есть вопрос закрывается сам где-то между 400 и 1400 мс
    // после начала ответов. Первая версия этого теста в такую щель и попала:
    // «раскрытия ещё нет» прошло, а «на часах не меньше десяти секунд» упало с
    // нулём, потому что окно кончилось, пока ведущий судил. Тест гонялся с
    // часами вместо того, чтобы их проверять.
    //
    // Длинное окно ничего не стоит именно здесь: смысл теста в том, что
    // ведущий закрывает вопрос рано, а не в том, что мы его дожидаемся.
    const previousWindow = process.env.ANSWERING_MS;
    process.env.ANSWERING_MS = '30000';
    try {
    const revealedBefore = players.map((p) => p.watcher.all('judgements_revealed').length);
    const startedBefore = players.map((p) => p.watcher.all('question_started').length);

    const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
    expect(launched.status).toBeLessThan(300);
    await Promise.all(
      players.map((p, i) => p.watcher.waitForCount('question_started', startedBefore[i] + 1)),
    );

    // Фаза чтения: отказ, и отказ по HTTP, а не только в юнит-тесте. Там у
    // ведущего «продлить чтение», и закрытие означало бы вопрос, на который
    // никто не успел ответить.
    const tooEarly = await host.http.post(`/tournaments/${tournamentId}/close-question`);
    expect(tooEarly.status).toBeLessThan(300);
    expect(tooEarly.body.closed).toBe(false);

    // Идентификатор вопроса берём с экрана ведущего, как остальные тесты
    // этого набора: что именно возвращает сам запуск — я не проверял.
    const opened = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    expect(opened.status).toBe(200);
    const openQuestionId = opened.body.currentQuestion.questionId;
    expect(typeof openQuestionId).toBe('string');

    const { readingMs } = questionTimings();
    await new Promise((r) => setTimeout(r, readingMs + 100));

    // Все, кроме последнего. Последний молчит — и именно он держит часы: у
    // него нет строки ответа, значит нет суждения, значит число суждений
    // никогда не догонит число игроков и досрочное раскрытие не сработает.
    for (const p of players.slice(0, -1)) {
      const sent = await p.http.post('/answers/submit', {
        tournamentId,
        questionId: openQuestionId,
        answerText: `догадка ${p.nickname}`,
      });
      expect(sent.status).toBeLessThan(300);
    }

    const state = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    expect(state.status).toBe(200);
    expect(state.body.phase).toBe('answering');
    for (const answer of state.body.currentAnswers) {
      const ruled = await host.http.post('/judgements', {
        answerId: answer.id,
        decision: answer.userId === players[0].id ? 'ACCEPTED' : 'REJECTED',
      });
      expect(ruled.status).toBeLessThan(300);
    }

    // Всё судимо, и раскрытия всё равно нет: его держит молчащий. Это и есть
    // те 30 секунд, за которыми кнопка и нужна — проверяем, что их правда
    // нечем сократить, прежде чем сокращать.
    await new Promise((r) => setTimeout(r, 300));
    for (const [i, p] of players.entries()) {
      expect(p.watcher.all('judgements_revealed')).toHaveLength(revealedBefore[i]);
    }

    // И часы при этом ещё идут — иначе мерить было бы нечего.
    const stillTicking = await host.http.get(`/tournaments/${tournamentId}/live-state`);
    expect(stillTicking.body.timerSeconds).toBeGreaterThanOrEqual(10);

    const t0 = Date.now();
    const closed = await host.http.post(`/tournaments/${tournamentId}/close-question`);
    expect(closed.status).toBeLessThan(300);
    expect(closed.body.closed).toBe(true);

    await Promise.all(
      players.map((p, i) => p.watcher.waitForCount('judgements_revealed', revealedBefore[i] + 1)),
    );
    const elapsed = Date.now() - t0;
    // Замер, а не вера: раскрытие пришло вместо того, чтобы ждать остаток
    // окна, которое только что насчитывало не меньше десяти секунд.
    expect(elapsed).toBeLessThan(5_000);

    // Молчавший получил ровно то же, что при истёкших часах, — тем же путём.
    const silent = players[players.length - 1];
    const row = await api.prisma.answer.findFirst({
      where: { tournamentId, userId: silent.id },
      orderBy: { submittedAt: 'desc' },
      include: { judgement: true },
    });
    expect(row?.answerText).toBe('');
    expect(row?.judgement?.decision).toBe('REJECTED');
    expect(row?.judgement?.reasonCode).toBe('NO_ANSWER');

    // Второе нажатие — тихий отказ, а не второе закрытие. Ведущий нажмёт ещё
    // раз, не поверив, что сработало.
    const again = await host.http.post(`/tournaments/${tournamentId}/close-question`);
    expect(again.status).toBeLessThan(300);
    expect(again.body.closed).toBe(false);
    } finally {
      process.env.ANSWERING_MS = previousWindow;
    }
  });
});
