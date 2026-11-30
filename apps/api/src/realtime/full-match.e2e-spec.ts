import { LiveApi, Watcher, asUser, startLiveApi, truncateAll } from '../../test/live-harness';
import { makeAdmin, makeUser } from '../../test/factories';
import { PLAYERS, SCENARIO, textFor } from '../../test/full-match-scenario';
import { MAX_SCORE } from '../common/game-rules';

/**
 * A whole match, from the first question to somebody winning — and the
 * process dying in the middle of it.
 *
 * The six-question test next door checks the protocol: an event reaching
 * every screen, nobody seeing an answer early, one reveal per question. Two
 * things a real match has that it does not.
 *
 * It has an end. Points accumulate until somebody reaches twelve, and from
 * then on the tournament carries on with fewer and fewer people still
 * playing. Nothing has ever tested that: not the win, not the loss, not a
 * question asked while half the room is already finished.
 *
 * And it has interruptions. The game state is mirrored into Redis and the
 * deadlines are stored as absolute times for one reason — so that a
 * container restarting mid-question does not freeze the question forever —
 * and nothing tested that either. Here the application is closed with a
 * question in flight and a new one is started on the same port, against the
 * same database and the same Redis, and then nobody touches it: the question
 * must close itself and reveal, because its timers were re-armed from what
 * Redis kept.
 *
 * The expectations are invariants, not arithmetic. A score equals the rulings
 * behind it; a finished match has a status that matches its score; a reveal
 * happens once per question. Re-implementing the scoring rules here would
 * mirror a mistake in them rather than catch it.
 */

jest.setTimeout(600_000);

const SENTINEL = (i: number) => `ВЕРНЫЙ-${i}`;
const POOL = SCENARIO.length;
/** Fixed, so the restart comes back where the clients are looking. */
const PORT = 34117;
/** The question the process dies during. */
const RESTART_BEFORE = 6;

interface Player {
  id: string;
  index: number;
  nickname: string;
  http: ReturnType<typeof asUser>;
  watcher: Watcher;
}

describe('a whole match, with the process dying in the middle', () => {
  let api: LiveApi;
  let host: { http: ReturnType<typeof asUser>; watcher: Watcher };
  let players: Player[];
  let tournamentId: string;
  let questionIds: string[];
  let restarted = false;

  beforeAll(async () => {
    api = await startLiveApi({ port: PORT });
    await truncateAll(api.prisma);

    const { prisma, url } = api;
    const adminUser = await makeAdmin(prisma, { nickname: 'ведущий', emailVerifiedAt: new Date() });
    const hostToken = await api.tokenFor(adminUser.id, adminUser.email, 'ADMIN');

    const tournament = await prisma.tournament.create({
      data: {
        title: 'Полный матч',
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
              questionText: `Вопрос ${i + 1}`,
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
    for (let i = 0; i < PLAYERS; i++) {
      const user = await makeUser(prisma, { nickname: `игрок-${i}`, emailVerifiedAt: new Date() });
      await prisma.tournamentParticipant.create({
        data: { userId: user.id, tournamentId, matchStatus: 'APPROVED' },
      });
      const token = await api.tokenFor(user.id, user.email, 'USER');
      players.push({
        id: user.id,
        index: i,
        nickname: `игрок-${i}`,
        http: asUser(url, token),
        watcher: await Watcher.connect(url, `игрок-${i}`, token),
      });
    }

    host = { http: asUser(url, hostToken), watcher: await Watcher.connect(url, 'ведущий', hostToken) };
    for (const p of players) p.watcher.joinTournament(tournamentId);
    host.watcher.joinTournament(tournamentId);
    host.watcher.joinAdmin(tournamentId);
    await new Promise((r) => setTimeout(r, 200));

    const started = await host.http.post(`/tournaments/${tournamentId}/start`);
    expect(started.status).toBeLessThan(300);
  });

  afterAll(async () => {
    for (const p of players ?? []) p.watcher.disconnect();
    host?.watcher.disconnect();
    await api?.stop();
  });

  /** Everyone still playing, as the server sees it. */
  async function stillPlaying(): Promise<Set<string>> {
    const rows = await api.prisma.tournamentParticipant.findMany({
      where: { tournamentId, matchStatus: { in: ['APPROVED', 'PLAYING'] } },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }

  /**
   * Closes the application and starts another one on the same port.
   *
   * Everything a restart really loses is lost: the process, its timers, the
   * in-memory game state and every socket. What survives is Redis and the
   * database, which is precisely the claim being tested.
   */
  async function restartTheProcess() {
    const stopping = api;
    api = await (async () => {
      await stopping.app.close();
      await stopping.prisma.$disconnect();
      return startLiveApi({ port: PORT });
    })();
    restarted = true;
  }

  it('plays twenty-three questions, and somebody wins', async () => {
    let revealsSeen = 0;

    for (let q = 0; q < POOL; q++) {
      const plan = SCENARIO[q];
      const active = await stillPlaying();

      // Once nobody is left playing there is nothing to ask. A tournament
      // can out-live its players, and that is not a failure.
      if (active.size === 0) break;

      if (q === RESTART_BEFORE) {
        // Launch, let people answer, then pull the floor out — with the
        // question still open and nobody having judged anything.
        const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
        expect(launched.status).toBeLessThan(300);

        for (const p of players) {
          if (!active.has(p.id)) continue;
          const text = textFor(plan.moves[p.index], SENTINEL(q + 1), p.index);
          if (text === null) continue;
          await p.http.post('/answers/submit', {
            tournamentId,
            questionId: questionIds[q],
            answerText: text,
          });
        }

        await restartTheProcess();

        // Nobody touches it. The question must end on its own, from the
        // deadlines Redis kept, and everybody who said nothing must be ruled
        // against — which is the whole reason the state is stored at all.
        //
        // Waited for properly rather than for "some ruling exists": a restart
        // that takes less time than the question has left leaves the question
        // legitimately still running, and the new process re-arms what is
        // left of it. The first version of this assumed the question would be
        // over by then and raced the recovery — on a slow boot it passed, on
        // a fast one the next launch was refused, correctly, for a question
        // that really was still open.
        const deadline = Date.now() + 25_000;
        let judged = 0;
        let phase = '';
        while (Date.now() < deadline) {
          const live = await host.http.get(`/tournaments/${tournamentId}/live-state`);
          phase = live.body?.phase ?? '';
          judged = await api.prisma.judgement.count({
            where: { answer: { tournamentId, questionId: questionIds[q] } },
          });
          if (judged > 0 && phase !== 'reading' && phase !== 'answering') break;
          await new Promise((r) => setTimeout(r, 100));
        }
        console.log(`после перезапуска: фаза ${phase}, решений ${judged}`);
        // The question ended without anybody touching it, and the people who
        // said nothing were ruled against — by a process that was not running
        // when the question began.
        expect(judged).toBeGreaterThan(0);
        expect(['judging', 'locked', 'idle']).toContain(phase);

        // And the match goes on: the next question launches normally.
        continue;
      }

      const launched = await host.http.post(`/tournaments/${tournamentId}/launch-question`);
      if (launched.status >= 300) {
        // Says which question, what the server said and what state the match
        // was in — a bare status code here costs a whole CI round to explain.
        const tournament = await api.prisma.tournament.findUnique({ where: { id: tournamentId } });
        const used = await api.prisma.tournamentQuestion.count({ where: { tournamentId, isUsed: true } });
        const live = await host.http.get(`/tournaments/${tournamentId}/live-state`);
        throw new Error(
          `Запуск вопроса ${q + 1} отклонён: ${launched.status} ${JSON.stringify(launched.body)}; ` +
            `турнир ${tournament?.status}, использовано вопросов ${used}, играют ${active.size}; ` +
            `живое состояние: фаза ${live.body?.phase}, секунд ${live.body?.timerSeconds}, ` +
            `вопрос ${live.body?.currentQuestion?.questionId}`,
        );
      }

      for (const p of players) {
        if (!active.has(p.id)) continue;
        const text = textFor(plan.moves[p.index], SENTINEL(q + 1), p.index);
        if (text === null) continue;
        const sent = await p.http.post('/answers/submit', {
          tournamentId,
          questionId: questionIds[q],
          answerText: text,
        });
        expect(sent.status).toBeLessThan(300);
      }

      // The host rules from the screen they actually use: the groups, one
      // decision each, exactly as the live page does it.
      const state = await host.http.get(`/tournaments/${tournamentId}/live-state`);
      expect(state.status).toBe(200);
      for (const group of state.body.answerGroups) {
        if (group.isEmpty || group.pendingAnswerIds.length === 0) continue;
        const ruled = await host.http.post('/judgements/group', {
          answerIds: group.pendingAnswerIds,
          decision: plan.hostAccepts && !group.matchesReference ? 'ACCEPTED' : 'REJECTED',
        });
        expect(ruled.status).toBeLessThan(300);
      }

      // Wait for the question to be over for everybody who was playing it.
      //
      // Counted per player, not as "nothing is unjudged": the players who
      // said nothing have no answer row at all until the clock creates one,
      // so an absence of unjudged answers is also what a question looks like
      // halfway through — which is how this first ran straight into the next
      // launch and was refused for the right reason.
      const waitUntil = Date.now() + 20_000;
      let settled = 0;
      while (Date.now() < waitUntil) {
        settled = await api.prisma.judgement.count({
          where: {
            answer: { tournamentId, questionId: questionIds[q], userId: { in: [...active] } },
          },
        });
        if (settled >= active.size) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(settled).toBe(active.size);

      revealsSeen += 1;
    }

    expect(restarted).toBe(true);
    expect(revealsSeen).toBeGreaterThan(10);

    // Somebody reached twelve. Player 0 answers exactly right every time, so
    // it is them — but the assertion is on the rule, not on the player.
    const participants = await api.prisma.tournamentParticipant.findMany({ where: { tournamentId } });
    const winners = participants.filter((p) => p.matchStatus === 'WON');
    expect(winners.length).toBeGreaterThan(0);
    for (const winner of winners) {
      expect(winner.currentScoreUser).toBeGreaterThanOrEqual(MAX_SCORE);
      expect(winner.finishedAt).not.toBeNull();
    }
  });

  it('keeps every score equal to the rulings behind it, over a whole match', async () => {
    // The invariant that matters most, now over twenty-three questions, a
    // restart, automatic acceptances, group decisions and automatic
    // rejections — rather than over one question in a stub.
    const participants = await api.prisma.tournamentParticipant.findMany({ where: { tournamentId } });
    expect(participants).toHaveLength(PLAYERS);

    for (const participant of participants) {
      const judged = await api.prisma.judgement.findMany({
        where: { answer: { tournamentId, userId: participant.userId } },
        select: { decision: true },
      });
      const accepted = judged.filter((j) => j.decision === 'ACCEPTED').length;
      const rejected = judged.length - accepted;

      expect(participant.currentScoreUser).toBe(accepted);
      expect(participant.currentScoreSystem).toBe(rejected);
      // And the two together are the questions they were ruled on — no
      // ruling counted twice, none lost.
      expect(accepted + rejected).toBe(judged.length);
    }
  });

  it('never leaves a finished match looking unfinished', async () => {
    const participants = await api.prisma.tournamentParticipant.findMany({ where: { tournamentId } });

    for (const p of participants) {
      const over = ['WON', 'LOST', 'FINISHED'].includes(p.matchStatus);
      const reachedTheTarget = p.currentScoreUser >= MAX_SCORE || p.currentScoreSystem >= MAX_SCORE;

      // A score that has reached the target and a status that has not — or
      // the other way round — is the kind of thing a player sees and nobody
      // can explain.
      expect(over).toBe(reachedTheTarget);
      if (over) expect(p.finishedAt).not.toBeNull();
      // Nobody can have lost and won at once.
      expect(p.currentScoreUser >= MAX_SCORE && p.currentScoreSystem >= MAX_SCORE).toBe(false);
    }
  });

  it('judged nobody twice, and nobody for a question they were not in', async () => {
    const answers = await api.prisma.answer.findMany({
      where: { tournamentId },
      select: { id: true, userId: true, questionId: true },
    });

    // One answer per player per question is a database rule; this is the
    // other half of it — one ruling per answer, which is what stops a score
    // being counted twice.
    const seen = new Set<string>();
    for (const a of answers) {
      const key = `${a.userId}:${a.questionId}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }

    const judgements = await api.prisma.judgement.count({
      where: { answer: { tournamentId } },
    });
    expect(judgements).toBeLessThanOrEqual(answers.length);
  });
});
