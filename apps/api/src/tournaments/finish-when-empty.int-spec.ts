import { prisma } from '../../test/setup-integration';
import { makeAdmin, makeTournament, makeUser } from '../../test/factories';
import { TournamentsService } from './tournaments.service';
import { AnswerVariantsService } from '../answer-variants/answer-variants.service';

/**
 * A tournament with nobody left to play it is over.
 *
 * Found by the first full rehearsal against the live server, 01.12.2026. By
 * the nineteenth question all eight players had finished — some won, some
 * lost — and the tournament carried on: the host could launch question after
 * question into an empty room, and each sat out its full thirty seconds
 * before anyone could launch the next. Five questions, two and a half
 * minutes, nobody playing. The match ended only because the rehearsal
 * pressed "finish" itself.
 *
 * Reading the code afterwards said why: FINISHED was set in exactly one
 * place, the host's own button. Nothing else in the application could end a
 * tournament, so one nobody ends stays live for good — a host who closes the
 * laptop after the last player is out leaves it running on the site.
 *
 * No hand-testing would have found this. It needs every player to reach a
 * terminal score and somebody to keep pressing afterwards, which a person
 * running a real match never does.
 */
describe('a tournament nobody is left to play (integration)', () => {
  // Заглушки ровно под то, что трогает завершение: оно рассылает
  // уведомления и объявляет об окончании всем экранам. Имена сверены с
  // notifyUser и с finish(), а не вспомнены.
  const realtime = {
    getGameState: () => null,
    tournamentFinished: () => {},
    broadcastTournamentListUpdate: () => {},
  } as any;
  const notifications = { create: async () => {} } as any;
  const queue = { queueEmail: async () => {} } as any;
  const playerStats = {} as any;

  function service() {
    return new TournamentsService(
      prisma as any,
      realtime,
      notifications,
      queue,
      playerStats,
      new AnswerVariantsService(prisma as any),
    );
  }

  async function liveMatch(statuses: string[]) {
    const host = await makeAdmin(prisma);
    const tournament = await makeTournament(prisma, host.id, { status: 'LIVE' });
    for (const matchStatus of statuses) {
      const player = await makeUser(prisma);
      await prisma.tournamentParticipant.create({
        data: { userId: player.id, tournamentId: tournament.id, matchStatus: matchStatus as any },
      });
    }
    return tournament;
  }

  const statusOf = async (id: string) =>
    (await prisma.tournament.findUnique({ where: { id }, select: { status: true } }))?.status;

  it('ends when every player has finished', async () => {
    const tournament = await liveMatch(['WON', 'LOST', 'LOST', 'FINISHED']);

    await expect(service().finishIfNobodyLeft(tournament.id)).resolves.toBe(true);
    expect(await statusOf(tournament.id)).toBe('FINISHED');
  });

  it('leaves it alone while even one player is still in', async () => {
    // The case that must never fire: seven are out, one is still answering.
    const tournament = await liveMatch(['WON', 'LOST', 'LOST', 'LOST', 'LOST', 'LOST', 'LOST', 'PLAYING']);

    await expect(service().finishIfNobodyLeft(tournament.id)).resolves.toBe(false);
    expect(await statusOf(tournament.id)).toBe('LIVE');
  });

  it('counts an approved player who has not started as still in', async () => {
    const tournament = await liveMatch(['WON', 'APPROVED']);

    await expect(service().finishIfNobodyLeft(tournament.id)).resolves.toBe(false);
    expect(await statusOf(tournament.id)).toBe('LIVE');
  });

  it('does not end a tournament nobody has joined yet', async () => {
    // Empty is not the same as emptied. This one is waiting for people to
    // arrive, and ending it would be the opposite of the point.
    const tournament = await liveMatch([]);

    await expect(service().finishIfNobodyLeft(tournament.id)).resolves.toBe(false);
    expect(await statusOf(tournament.id)).toBe('LIVE');
  });

  it('touches nothing that is not running', async () => {
    const host = await makeAdmin(prisma);
    for (const status of ['SCHEDULED', 'FINISHED', 'DRAFT']) {
      const t = await makeTournament(prisma, host.id, { status: status as any });
      const player = await makeUser(prisma);
      await prisma.tournamentParticipant.create({
        data: { userId: player.id, tournamentId: t.id, matchStatus: 'LOST' },
      });

      await expect(service().finishIfNobodyLeft(t.id)).resolves.toBe(false);
      expect(await statusOf(t.id)).toBe(status);
    }
  });

  it('says no twice rather than finishing twice', async () => {
    // Called after every group decision, so it runs far more often than it
    // acts. The second call must be a quiet no, not a second finish.
    const tournament = await liveMatch(['WON', 'LOST']);

    await expect(service().finishIfNobodyLeft(tournament.id)).resolves.toBe(true);
    await expect(service().finishIfNobodyLeft(tournament.id)).resolves.toBe(false);
    expect(await statusOf(tournament.id)).toBe('FINISHED');
  });

  it('refuses to launch into an empty room, and ends the match instead', async () => {
    // The shape the rehearsal actually hit: the host presses "next question"
    // when there is nobody to ask.
    const tournament = await liveMatch(['WON', 'LOST']);

    await expect(service().launchNextQuestion(tournament.id)).rejects.toThrow(/завершён/);
    expect(await statusOf(tournament.id)).toBe('FINISHED');
  });
});
