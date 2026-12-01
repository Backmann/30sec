import { prisma } from '../../test/setup-integration';
import { makeAdmin, makeTournament, makeUser } from '../../test/factories';
import { containsAnswerKey } from './answer-disclosure';
import { TournamentsService } from '../tournaments/tournaments.service';
import { VotesService } from '../votes/votes.service';
import { AnswersService } from '../answers/answers.service';
import { SpectatorsService } from '../spectators/spectators.service';
import { ProfilesService } from '../profiles/profiles.service';
import { AchievementsService } from '../achievements/achievements.service';
import { PlayerStatsService } from '../player-stats/player-stats.service';
import { AnswerVariantsService } from '../answer-variants/answer-variants.service';
import { JudgementsService } from '../judgements/judgements.service';

/**
 * One property, asserted against every door a player or a visitor can open:
 * while a question is being asked, nothing the API returns contains its
 * answer — or anybody else's answer to it.
 *
 * Written this way on purpose. A test per endpoint ("this field is absent
 * from that response") passes happily while the sixth endpoint, added later
 * by someone serving a different page, hands the same secret out through a
 * Prisma `include` three layers down. That is not hypothetical: it is what
 * happened here five times over. The answer travelled through the public vote
 * results, a player's own answer list, a spectator's saved answers, the
 * profile history, and — with every question's text and answer pictures — the
 * plain tournament endpoint, which any signed-in account could read before
 * the match began.
 *
 * So the sentinel below is planted in the database and then looked for in
 * everything that comes back out, whatever shape it has. A new endpoint that
 * leaks is caught by the test that already exists.
 *
 * The second half is just as important: the answer must still appear where
 * the game needs it — for the host, for the judge, at the reveal, and in the
 * archive of a finished match. A redactor that hides everything is not a fix,
 * it is a different bug.
 */

const SECRET = 'СЕКРЕТНЫЙ-ОТВЕТ-7f3c91';
const SECRET_IMAGE = 'https://example.invalid/answer-7f3c91.png';
const RIVAL_ANSWER = 'ОТВЕТ-СОПЕРНИКА-7f3c91';

describe('a running question keeps its answer (integration)', () => {
  // Realtime and the gateway only broadcast; the phase they report is the one
  // thing that matters here, so it is settable per test.
  let phaseState: { questionId: string; readingEndsAt: number; answeringEndsAt: number } | null =
    null;
  const realtime = {
    getGameState: () => phaseState,
    judgementReady: jest.fn(),
    adminOnlyJudgement: jest.fn(),
    startQuestion: jest.fn(),
    extendReading: jest.fn(),
    // Турнир может закончиться сам внутри решения судьи.
    tournamentFinished: jest.fn(),
    broadcastTournamentListUpdate: jest.fn(),
  };
  const notifications = { create: jest.fn() };
  // queueEmail среди заглушек, потому что завершение турнира рассылает письма:
  // с 01.12.2026 турнир может закончиться сам, когда играть стало некому, и
  // это происходит прямо из решения судьи.
  const queue = { addEmail: jest.fn(), scheduleTournamentReminder: jest.fn(), queueEmail: jest.fn() };

  const tournaments = () =>
    new TournamentsService(
      prisma as any,
      realtime as any,
      notifications as any,
      queue as any,
      new PlayerStatsService(prisma as any),
      new AnswerVariantsService(prisma as any),
    );
  const votes = () => new VotesService(prisma as any, new AchievementsService(prisma as any));
  const judgements = () =>
    new JudgementsService(
      prisma as any,
      realtime as any,
      // Настоящий: он заканчивает турнир, когда играть стало некому.
      new TournamentsService(prisma as any, realtime as any, notifications as any, queue as any, new PlayerStatsService(prisma as any), new AnswerVariantsService(prisma as any)),
      notifications as any,
      queue as any,
      new AchievementsService(prisma as any),
      new PlayerStatsService(prisma as any),
      new AnswerVariantsService(prisma as any),
    );
  // Judging is real rather than stubbed: submitting an answer now accepts an
  // exact match on the spot, and that is a path answers reach the host's
  // screen by. A stub here would make these tests pass without ever running
  // it — which is what happened when the dependency was simply missing: the
  // submission swallowed the resulting TypeError and carried on.
  const answers = () =>
    new AnswersService(prisma as any, realtime as any, judgements() as any);
  const spectators = () =>
    new SpectatorsService(
      prisma as any,
      { getGameState: () => phaseState } as any,
      new AchievementsService(prisma as any),
    );
  const profiles = () => new ProfilesService(prisma as any, new AchievementsService(prisma as any));

  /**
   * A match in the state where everything is at stake: question two has been
   * launched, the answering clock is running, one player has already
   * submitted and nothing has been judged yet.
   */
  async function liveMatch() {
    const admin = await makeAdmin(prisma);
    const player = await makeUser(prisma, { nickname: 'player_one' });
    const rival = await makeUser(prisma, { nickname: 'player_two' });
    const viewer = await makeUser(prisma, { nickname: 'viewer_one' });

    const tournament = await makeTournament(prisma, admin.id, { status: 'LIVE' });
    for (const u of [player, rival]) {
      await prisma.tournamentParticipant.create({
        data: { userId: u.id, tournamentId: tournament.id, matchStatus: 'PLAYING' },
      });
    }

    // Three questions: one already played, one being asked, one still to come.
    const made = [];
    for (let i = 0; i < 3; i++) {
      const question = await prisma.question.create({
        data: {
          category: 'LOGIC',
          status: 'ACTIVE',
          createdBy: admin.id,
          localizations: {
            create: {
              language: 'ru',
              questionText: `Вопрос ${i + 1}`,
              correctAnswerLocalized: `${SECRET}-${i + 1}`,
            },
          },
          answerImages: { create: { url: `${SECRET_IMAGE}?q=${i + 1}`, r2Key: `answers/${i}.png` } },
        },
      });
      await prisma.tournamentQuestion.create({
        data: {
          tournamentId: tournament.id,
          questionId: question.id,
          orderIndex: i,
          // Questions one and two have been launched; three has not. `isUsed`
          // turning true at launch is what made the public vote results leak.
          isUsed: i < 2,
        },
      });
      made.push(question);
    }
    const current = made[1];

    // The rival got their answer in first. Nothing is judged yet.
    await prisma.answer.create({
      data: {
        userId: rival.id,
        tournamentId: tournament.id,
        questionId: current.id,
        answerText: RIVAL_ANSWER,
      },
    });
    const mine = await prisma.answer.create({
      data: {
        userId: player.id,
        tournamentId: tournament.id,
        questionId: current.id,
        answerText: 'моя догадка',
      },
    });

    // A viewer saved a guess on the question being asked, as the spectator
    // page lets them.
    await prisma.spectatorAnswer.create({
      data: {
        userId: viewer.id,
        tournamentId: tournament.id,
        questionId: current.id,
        answerText: 'догадка зрителя',
      },
    });

    const now = Date.now();
    phaseState = {
      questionId: current.id,
      readingEndsAt: now - 1_000,
      answeringEndsAt: now + 25_000,
    };

    return { admin, player, rival, viewer, tournament, current, mine };
  }

  /** Everything a player or a visitor can ask for while the question runs. */
  async function everythingAPlayerCanSee(ctx: Awaited<ReturnType<typeof liveMatch>>) {
    const t = tournaments();
    return {
      'GET /tournaments': await t.findAll(ctx.player.id),
      'GET /tournaments/:id': await t.findOne(ctx.tournament.id, ctx.player.id),
      'GET /tournaments/:id/game-state': await t.getGameState(ctx.tournament.id, ctx.player.id),
      'GET /tournaments/:id/public-live': await t.getPublicLive(ctx.tournament.id),
      'GET /tournaments/:id/leaderboard': await t.leaderboard(ctx.tournament.id),
      'GET /votes/results/:id': await votes().getResults(ctx.tournament.id),
      'GET /answers/my/:id': await answers().getMyAnswers(ctx.tournament.id, ctx.player.id),
      'GET /spectator/live/:id': await spectators().getLiveState(ctx.tournament.id),
      'GET /spectator/my-answers/:id': await spectators().getMyAnswers(
        ctx.tournament.id,
        ctx.viewer.id,
      ),
      'GET /spectator/my-history': await spectators().getMyHistory(ctx.viewer.id),
      'GET /me/history/answers': await profiles().getMyAnswerHistory(ctx.player.id),
      'GET /players/:nickname': await profiles().getPublicProfile('player_one'),
    };
  }

  afterEach(() => {
    phaseState = null;
  });

  it('is not in any response a player or a visitor can ask for', async () => {
    const ctx = await liveMatch();
    const responses = await everythingAPlayerCanSee(ctx);

    const leaking = Object.entries(responses)
      .filter(([, body]) => JSON.stringify(body ?? null).includes(SECRET))
      .map(([route]) => route);

    expect(leaking).toEqual([]);
  });

  it('is not in any of them as a picture either', async () => {
    // The one sanitiser that existed stripped the answer text and left
    // `answerImages` behind. For an illustrated question the picture IS the
    // answer, which is why it gets its own assertion.
    const ctx = await liveMatch();
    const responses = await everythingAPlayerCanSee(ctx);

    const leaking = Object.entries(responses)
      .filter(([, body]) => JSON.stringify(body ?? null).includes(SECRET_IMAGE))
      .map(([route]) => route);

    expect(leaking).toEqual([]);
  });

  it('leaves no answer-bearing field behind, whatever it is called', async () => {
    // Stronger than looking for the sentinel: catches a field that holds an
    // answer loaded from somewhere this test did not plant one.
    const ctx = await liveMatch();
    const responses = await everythingAPlayerCanSee(ctx);

    const leaking = Object.entries(responses)
      .filter(([, body]) => containsAnswerKey(body))
      .map(([route]) => route);

    expect(leaking).toEqual([]);
  });

  it('does not hand a player the question pool before it is asked', async () => {
    // Question three has not been launched. Its text used to be readable by
    // any signed-in account, together with every other question in the
    // tournament, which settles the match before it starts.
    const ctx = await liveMatch();
    const body = JSON.stringify(await tournaments().findOne(ctx.tournament.id, ctx.player.id));

    expect(body).not.toContain('Вопрос 3');
    expect(body).not.toContain('Вопрос 2');
  });

  it('does not hand a player their rival\'s answer while the clock runs', async () => {
    // One GET, no admin anything: this was readable by any signed-in account
    // during the answering window, which is a complete way to cheat.
    const ctx = await liveMatch();
    const state = await tournaments().getGameState(ctx.tournament.id, ctx.player.id);

    expect(JSON.stringify(state)).not.toContain(RIVAL_ANSWER);
    // Their own answer still comes back — the page needs it to show "sent".
    expect(JSON.stringify(state)).toContain('моя догадка');
  });

  it('does not hand it to a signed-in account that is not even playing', async () => {
    const ctx = await liveMatch();
    const state = await tournaments().getGameState(ctx.tournament.id, ctx.viewer.id);

    expect(JSON.stringify(state)).not.toContain(RIVAL_ANSWER);
    expect(JSON.stringify(state)).not.toContain(SECRET);
  });

  // ─── and now the other half: it must still be there when it should ──────

  it('is there for the host, who is reading it out', async () => {
    const ctx = await liveMatch();
    const forAdmin = await tournaments().findOne(ctx.tournament.id, ctx.admin.id);

    expect(JSON.stringify(forAdmin)).toContain(SECRET);
    expect(JSON.stringify(forAdmin)).toContain(SECRET_IMAGE);
  });

  it('is there at the reveal, for the player', async () => {
    const ctx = await liveMatch();
    // The answering clock has run out: judging.
    phaseState = {
      questionId: ctx.current.id,
      readingEndsAt: Date.now() - 50_000,
      answeringEndsAt: Date.now() - 1_000,
    };

    const state = await tournaments().getGameState(ctx.tournament.id, ctx.player.id);
    expect(JSON.stringify(state)).toContain(`${SECRET}-2`);
  });

  it('is there at the reveal, for the audience', async () => {
    const ctx = await liveMatch();
    phaseState = {
      questionId: ctx.current.id,
      readingEndsAt: Date.now() - 50_000,
      answeringEndsAt: Date.now() - 1_000,
    };
    // The audience sees a ruling once it has been made.
    await prisma.judgement.create({
      data: { answerId: ctx.mine.id, judgeId: ctx.admin.id, decision: 'ACCEPTED', judgedAt: new Date() },
    });

    const live = await tournaments().getPublicLive(ctx.tournament.id);
    expect(JSON.stringify(live)).toContain(SECRET_IMAGE);
  });

  it('is there for a player whose own answer has already been ruled on', async () => {
    const ctx = await liveMatch();
    await prisma.judgement.create({
      data: { answerId: ctx.mine.id, judgeId: ctx.admin.id, decision: 'REJECTED', judgedAt: new Date() },
    });

    // Still mid-answering for everyone else, but this player's point is
    // settled, so nothing is left to gain.
    const state = await tournaments().getGameState(ctx.tournament.id, ctx.player.id);
    expect(JSON.stringify(state)).toContain(`${SECRET}-2`);
  });

  it('is in the archive once the match is over', async () => {
    const ctx = await liveMatch();
    await prisma.tournament.update({
      where: { id: ctx.tournament.id },
      data: { status: 'FINISHED', endAt: new Date() },
    });
    phaseState = null;

    // The voting page, which is public, and the player's own history.
    expect(JSON.stringify(await votes().getResults(ctx.tournament.id))).toContain(SECRET);
    expect(JSON.stringify(await profiles().getMyAnswerHistory(ctx.player.id))).toContain(SECRET);
  });

  it('is not in the archive while the match is still running', async () => {
    // The same two endpoints, one state earlier. This is the pair that makes
    // the condition meaningful rather than incidental.
    const ctx = await liveMatch();

    expect(JSON.stringify(await votes().getResults(ctx.tournament.id))).not.toContain(SECRET);
    expect(JSON.stringify(await profiles().getMyAnswerHistory(ctx.player.id))).not.toContain(
      SECRET,
    );
  });
});
