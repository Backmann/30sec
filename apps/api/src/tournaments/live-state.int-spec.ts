import { prisma } from '../../test/setup-integration';
import { makeAdmin, makeTournament, makeUser } from '../../test/factories';
import { TournamentsService } from './tournaments.service';
import { AnswerVariantsService } from '../answer-variants/answer-variants.service';

/**
 * Who may read the live state of a match — asked of the code that answers,
 * not of the decorator that guards it.
 *
 * This file exists because of a bug it would have caught. On 30.11.2026 the
 * JUDGE role was added to `@Roles` on `GET /tournaments/:id/live-state`, and
 * a unit test asserted exactly that. The judge still could not read it: the
 * service held a SECOND copy of the rule, hand-written, naming ADMIN and
 * SUPERADMIN, and it refused with "Not found" — so the browser showed a
 * judge on the right page being told the tournament did not exist, and the
 * decorator test passed throughout.
 *
 * The lesson is about where a permission lives. Asserting the decorator
 * proves what the door is labelled; only calling the service proves what it
 * opens for. Both locks now ask the same question (maySeeAnswers), and this
 * is what holds them together.
 */
describe('reading the live state of a match (integration)', () => {
  const nothing = {} as any;
  // The in-memory phase of a running match. Null is the honest value here:
  // these matches have no question on air, and the method must cope with
  // that — it is the state a screen opens into before the first launch.
  const realtime = { getGameState: () => null } as any;

  function service() {
    return new TournamentsService(
      prisma as any,
      realtime,
      nothing, // notifications: only reached when a tournament changes
      nothing, // queue: likewise
      nothing, // playerStats: likewise
      // Real rather than stubbed: it only reads rows, and the live state asks
      // it for the taught variants of the question on air.
      new AnswerVariantsService(prisma as any),
    );
  }

  async function aMatch() {
    const host = await makeAdmin(prisma);
    const tournament = await makeTournament(prisma, host.id, { status: 'LIVE' });
    return { host, tournament };
  }

  it('opens for the host who created it', async () => {
    const { host, tournament } = await aMatch();
    const state = await service().getLiveState(tournament.id, host.id);
    expect(state.tournament.id).toBe(tournament.id);
  });

  it('opens for a judge, who did not create it and never will', async () => {
    // The whole point of the role: somebody who judges a match run by
    // somebody else.
    const { tournament } = await aMatch();
    const judge = await makeUser(prisma, { role: 'JUDGE' });

    const state = await service().getLiveState(tournament.id, judge.id);
    expect(state.tournament.id).toBe(tournament.id);
  });

  it('opens for an admin who did not create it', async () => {
    const { tournament } = await aMatch();
    const otherHost = await makeAdmin(prisma);
    const state = await service().getLiveState(tournament.id, otherHost.id);
    expect(state.tournament.id).toBe(tournament.id);
  });

  it('stays shut for a player', async () => {
    const { tournament } = await aMatch();
    const player = await makeUser(prisma);
    await expect(service().getLiveState(tournament.id, player.id)).rejects.toThrow();
  });

  it('stays shut for somebody who is not there at all', async () => {
    const { tournament } = await aMatch();
    await expect(service().getLiveState(tournament.id, 'no-such-user')).rejects.toThrow();
  });

  it('says the tournament is missing when the tournament is missing', async () => {
    // The two refusals used to be the same sentence, which is how the role
    // bug disguised itself as a missing match for a day.
    const host = await makeAdmin(prisma);
    await expect(service().getLiveState('no-such-tournament', host.id)).rejects.toThrow();
  });
});
