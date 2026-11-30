import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GameGateway } from './game.gateway';
import { AnswerVariantsService } from '../answer-variants/answer-variants.service';
import {
  LiveView,
  LiveViewAudience,
  LiveViewRaw,
  buildLiveView,
  sameLivePicture,
} from './live-view';

/**
 * Builds the live view and sends it to whoever is watching.
 *
 * One load, many shapes: the data for a match is fetched once and then shaped
 * for each pair of eyes by the pure function in ./live-view. Eight players, a
 * host and a roomful of spectators cost one query and ten shapings, against
 * the one query per client per second the screens do today — and that query
 * pulls all 23 questions with their images, every participant and every
 * answer, every second, for every open screen.
 *
 * It pushes only when somebody is watching and only when the picture actually
 * changed. The deadlines it sends are absolute, so a client counts the
 * seconds itself and needs no message to do it: that is what replaces thirty
 * timer ticks per question with one message per real change.
 */
@Injectable()
export class LiveViewService {
  private readonly logger = new Logger(LiveViewService.name);

  /**
   * Monotonic per tournament, so a client can drop a view that arrives out of
   * order. Seeded from the clock rather than from zero: a restart would
   * otherwise start handing out revision 1 to clients holding a much higher
   * number, and every push would be ignored as stale.
   */
  private revisions = new Map<string, number>();

  /** The question whose synchronised reveal has already gone out. */
  private revealed = new Map<string, string>();

  /** The last picture each audience was sent, to avoid sending it twice. */
  private lastSent = new Map<string, Map<string, LiveView>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: GameGateway,
    private readonly variants: AnswerVariantsService,
  ) {}

  /** Called when the room has been shown a question's answer and rulings. */
  markRevealed(tournamentId: string, questionId: string | undefined | null) {
    if (questionId) this.revealed.set(tournamentId, questionId);
  }

  /** Called when a match ends: nothing about it is live any more. */
  forget(tournamentId: string) {
    this.revealed.delete(tournamentId);
    this.lastSent.delete(tournamentId);
  }

  private nextRevision(tournamentId: string): number {
    const next = Math.max((this.revisions.get(tournamentId) ?? 0) + 1, Date.now());
    this.revisions.set(tournamentId, next);
    return next;
  }

  /**
   * Everything a live match is, in one go.
   *
   * Only the question being played is loaded, with its pictures — not the
   * whole pool. The old route fetched all 23 questions with every image on
   * every poll, which is most of what made it expensive.
   */
  async load(tournamentId: string): Promise<LiveViewRaw> {
    const [tournament, totalQuestions, askedQuestions, currentTQ, participants] = await Promise.all([
      this.prisma.tournament.findUnique({
        where: { id: tournamentId },
        select: { id: true, title: true, type: true, status: true, startAt: true },
      }),
      this.prisma.tournamentQuestion.count({ where: { tournamentId } }),
      this.prisma.tournamentQuestion.count({ where: { tournamentId, isUsed: true } }),
      this.prisma.tournamentQuestion.findFirst({
        where: { tournamentId, isUsed: true },
        orderBy: { orderIndex: 'desc' },
        include: {
          question: {
            include: {
              localizations: true,
              questionImages: { orderBy: { orderIndex: 'asc' } },
              answerImages: { orderBy: { orderIndex: 'asc' } },
            },
          },
        },
      }),
      this.prisma.tournamentParticipant.findMany({
        where: { tournamentId, matchStatus: { in: ['APPROVED', 'PLAYING', 'WON', 'LOST', 'FINISHED'] } },
        include: {
          user: { include: { profile: { select: { nickname: true, countryCode: true, flagCode: true } } } },
        },
        orderBy: { currentScoreUser: 'desc' },
      }),
    ]);

    if (!tournament) throw new NotFoundException('Турнир не найден');

    const [answers, references, spectatorCount] = await Promise.all([
      currentTQ
        ? this.prisma.answer.findMany({
            where: { tournamentId, questionId: currentTQ.questionId },
            include: {
              user: { include: { profile: { select: { nickname: true, countryCode: true, flagCode: true } } } },
              judgement: true,
            },
            orderBy: { submittedAt: 'asc' },
          })
        : Promise.resolve([]),
      currentTQ ? this.variants.referencesFor(currentTQ.questionId) : Promise.resolve([]),
      currentTQ
        ? this.prisma.spectatorAnswer
            .findMany({
              where: { tournamentId, questionId: currentTQ.questionId },
              distinct: ['userId'],
              select: { userId: true },
            })
            .then((rows) => rows.length)
        : Promise.resolve(0),
    ]);

    return {
      now: Date.now(),
      revision: this.nextRevision(tournamentId),
      tournament,
      totalQuestions,
      askedQuestions,
      gameState: this.gateway.getGameState(tournamentId),
      question: currentTQ
        ? {
            questionId: currentTQ.questionId,
            orderIndex: currentTQ.orderIndex,
            localizations: currentTQ.question.localizations.map((l) => ({
              language: l.language,
              questionText: l.questionText,
              correctAnswer: l.correctAnswerLocalized,
            })),
            questionImages: (currentTQ.question as any).questionImages ?? [],
            answerImages: (currentTQ.question as any).answerImages ?? [],
          }
        : null,
      participants: participants.map((p) => ({
        userId: p.userId,
        nickname: p.user.profile?.nickname,
        countryCode: p.user.profile?.countryCode,
        flagCode: p.user.profile?.flagCode,
        scoreUser: p.currentScoreUser,
        scoreSystem: p.currentScoreSystem,
        matchStatus: p.matchStatus,
      })),
      answers: answers.map((a) => ({
        id: a.id,
        userId: a.userId,
        nickname: a.user.profile?.nickname,
        countryCode: a.user.profile?.countryCode,
        flagCode: a.user.profile?.flagCode,
        answerText: a.answerText,
        submittedAt: a.submittedAt,
        judged: !!a.judgement,
        decision: a.judgement?.decision ?? null,
        reasonCode: a.judgement?.reasonCode ?? null,
        judgementId: a.judgement?.id ?? null,
        answeredDuringReading: a.answeredDuringReading,
      })),
      references,
      revealedQuestionId: this.revealed.get(tournamentId) ?? null,
      spectatorCount,
      onlineCount: this.gateway.getOnlineCount(tournamentId),
    };
  }

  /** The view for one viewer, for the HTTP route. */
  async viewFor(tournamentId: string, audience: LiveViewAudience): Promise<LiveView> {
    return buildLiveView(await this.load(tournamentId), audience);
  }

  /**
   * Send the current view to everybody watching this match.
   *
   * Nobody watching means no query at all — which is the normal state of a
   * tournament that is not being played, and the reason this can be called
   * from every place the match changes without thinking about cost.
   */
  async push(tournamentId: string): Promise<void> {
    const audiences = this.gateway.liveAudiences(tournamentId);
    if (audiences.length === 0) return;

    const raw = await this.load(tournamentId);
    const sent = this.lastSent.get(tournamentId) ?? new Map<string, LiveView>();

    for (const audience of audiences) {
      const view = buildLiveView(raw, audience);
      // The same picture again is not worth a message: the client is already
      // counting the seconds down from the deadline it has.
      if (sameLivePicture(sent.get(audience.key) ?? null, view)) continue;
      sent.set(audience.key, view);
      this.gateway.emitLiveView(audience.socketIds, view);
    }

    this.lastSent.set(tournamentId, sent);
  }

  /** Fire-and-forget, for the many places in a match that change the picture. */
  pushSoon(tournamentId: string): void {
    void this.push(tournamentId).catch((err) =>
      this.logger.warn(`Не удалось разослать представление ${tournamentId}: ${err?.message}`),
    );
  }
}
