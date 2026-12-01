import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { RealtimeService } from '../realtime/realtime.service';
import { TournamentsService } from '../tournaments/tournaments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { QueueService } from '../queues/queue.service';
import { JudgeAnswerDto } from './dto/judge-answer.dto';
import { JudgeGroupDto } from './dto/judge-group.dto';
import { PlayerStatsService } from '../player-stats/player-stats.service';
import { AnswerVariantsService } from '../answer-variants/answer-variants.service';
import {
  EXACT_MATCH_REASON,
  autoAcceptEnabled,
  matchesReference,
} from '../common/answer-matching';
import {
  MAX_SCORE,
  QUESTIONS_PER_TOURNAMENT,
  accuracyPercent,
  applyJudgement,
  deriveMatchStatus,
  isMatchOver,
  wasDecisiveWin,
} from '../common/game-rules';

@Injectable()
export class JudgementsService {
  // Thresholds and the win condition live in ../common/game-rules, which is
  // covered by tests. Keeping local copies is what let them drift apart.
  private readonly MAX_SCORE = MAX_SCORE;
  private readonly MAX_QUESTIONS = QUESTIONS_PER_TOURNAMENT;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly tournaments: TournamentsService,
    private readonly notifications: NotificationsService,
    private readonly queue: QueueService,
    private readonly achievements: AchievementsService,
    private readonly playerStats: PlayerStatsService,
    private readonly variants: AnswerVariantsService,
  ) {}

  // ─── Admin: Judge an answer ───────────────────
  async judge(dto: JudgeAnswerDto, judgeId: string) {
    // Find the answer
    const answer = await this.prisma.answer.findUnique({
      where: { id: dto.answerId },
      include: { judgement: true },
    });
    if (!answer) throw new NotFoundException('Ответ не найден');
    if (answer.judgement) throw new BadRequestException('Ответ уже оценён');

    // Create judgement
    const judgement = await this.prisma.judgement.create({
      data: {
        answerId: dto.answerId,
        judgeId,
        decision: dto.decision,
        reasonCode: dto.reasonCode || null,
        judgedAt: new Date(),
      },
    });

    // Update score
    const participant = await this.prisma.tournamentParticipant.findUnique({
      where: {
        userId_tournamentId: {
          userId: answer.userId,
          tournamentId: answer.tournamentId,
        },
      },
    });
    if (!participant) throw new NotFoundException('Участник не найден');

    let scoreUser = participant.currentScoreUser;
    let scoreSystem = participant.currentScoreSystem;

    ({ scoreUser, scoreSystem } = applyJudgement(scoreUser, scoreSystem, dto.decision as any));

    // Update player stats
    await this.prisma.playerStat.updateMany({
      where: { userId: answer.userId },
      data: {
        totalAnswered: { increment: 1 },
        ...(dto.decision === 'ACCEPTED'
          ? { totalCorrect: { increment: 1 }, currentStreak: { increment: 1 } }
          : { totalWrong: { increment: 1 }, currentStreak: 0 }),
      },
    });

    // Update best streak if needed
    if (dto.decision === 'ACCEPTED') {
      const stats = await this.prisma.playerStat.findUnique({
        where: { userId: answer.userId },
      });
      if (stats && stats.currentStreak > stats.bestStreak) {
        await this.prisma.playerStat.update({
          where: { userId: answer.userId },
          data: { bestStreak: stats.currentStreak },
        });
      }
    }

    // Check match end (12 points or 23 questions)
    const derived = deriveMatchStatus(scoreUser, scoreSystem);
    const matchStatus = derived === 'PLAYING' ? participant.matchStatus : derived;

    // Update participant
    const updatedParticipant = await this.prisma.tournamentParticipant.update({
      where: { id: participant.id },
      data: {
        currentScoreUser: scoreUser,
        currentScoreSystem: scoreSystem,
        matchStatus,
        ...(isMatchOver(matchStatus) ? { finishedAt: new Date() } : {}),
      },
    });

    // Update accuracy percent
    const stats = await this.prisma.playerStat.findUnique({
      where: { userId: answer.userId },
    });
    if (stats && stats.totalAnswered > 0) {
      await this.prisma.playerStat.update({
        where: { userId: answer.userId },
        data: { accuracyPercent: accuracyPercent(stats.totalCorrect, stats.totalAnswered) },
      });
    }

    // Record 12-0 wins/losses
    if (matchStatus === 'WON' && scoreSystem === 0) {
      await this.prisma.playerStat.updateMany({
        where: { userId: answer.userId },
        data: { wins12_0: { increment: 1 } },
      });
    }
    if (matchStatus === 'LOST' && scoreUser === 0) {
      await this.prisma.playerStat.updateMany({
        where: { userId: answer.userId },
        data: { losses0_12: { increment: 1 } },
      });
    }

    // Emit realtime judgement
    const questionLoc = await this.prisma.questionLocalization.findFirst({
      where: { questionId: answer.questionId },
    });
    await this.realtime.judgementReady(answer.tournamentId, {
      userId: answer.userId,
      answerId: answer.id,
      decision: dto.decision,
      correctAnswer: questionLoc?.correctAnswerLocalized || '',
      scoreUser,
      scoreSystem,
      matchStatus,
      questionId: answer.questionId,
    });

    // ─── Auto rank assignment ─────────────────────
    await this.playerStats.updateRank(answer.userId);

    // ─── Achievements ─────────────────────────────
    // Deliberately last: by this point the judgement is stored and already
    // broadcast, so nothing here can disturb a match in progress. grant()
    // swallows its own errors, but the counting queries around it can throw.
    try {
      await this.awardAchievements(answer.userId, answer.tournamentId, {
        decision: dto.decision,
        currentStreak: stats?.currentStreak ?? 0,
        totalAnswered: stats?.totalAnswered ?? 0,
        matchStatus,
        scoreUser,
        scoreSystem,
        answeredDuringReading: answer.answeredDuringReading,
      });
    } catch (err) {
      console.error('Achievement award failed:', err?.message);
    }

    return {
      judgement,
      score: {
        user: scoreUser,
        system: scoreSystem,
        matchStatus,
      },
    };
  }

  /**
   * One decision for every player who gave the same answer.
   *
   * This is the host's side of grouping: the screen shows distinct answers
   * with the players behind them, and a single click settles the group. At
   * eight players a question that everybody answered the same way costs one
   * decision instead of eight.
   *
   * Two things it deliberately does not do.
   *
   * It is not one transaction. Each ruling is the same twelve-to-eighteen
   * writes `judge()` has always made, and wrapping them in a transaction is
   * the score-as-derived-state change, which is a separate and larger piece
   * of work. If one fails halfway, the rulings already made stand, the rest
   * stay pending, and the response says exactly which — so the host's screen
   * shows a smaller group rather than a wrong total.
   *
   * It does not refuse the whole group because one answer is already ruled
   * on. During a live question an answer can be judged by hand a moment
   * before the group click lands; those are skipped and reported, because
   * refusing everything would leave the host to work out which one it was.
   */
  async judgeGroup(dto: JudgeGroupDto, judgeId: string) {
    const answers = await this.prisma.answer.findMany({
      where: { id: { in: dto.answerIds } },
      include: { judgement: true },
      orderBy: { submittedAt: 'asc' },
    });

    const missing = dto.answerIds.filter((id) => !answers.some((a) => a.id === id));
    if (missing.length > 0) throw new NotFoundException('Часть ответов не найдена');

    // One decision belongs to one question. A request mixing questions or
    // tournaments is a bug on the screen, not something to half-apply.
    const questions = new Set(answers.map((a) => `${a.tournamentId}:${a.questionId}`));
    if (questions.size > 1) {
      throw new BadRequestException('Ответы относятся к разным вопросам');
    }

    const pending = answers.filter((a) => !a.judgement);
    const skipped = answers.filter((a) => a.judgement).map((a) => a.id);
    if (pending.length === 0) {
      throw new BadRequestException('Все ответы в этой группе уже оценены');
    }

    const decided: Array<{ answerId: string; userId: string; scoreUser: number; scoreSystem: number }> = [];
    const failed: Array<{ answerId: string; error: string }> = [];
    let remembered: { created: boolean; reason?: string; variant?: unknown } | null = null;

    // "Засчитать и запомнить": the question keeps this answer as also correct,
    // and from the next time it is asked the exact-match acceptance covers it
    // without anybody. Done before the rulings, deliberately — if remembering
    // is what the host asked for and it fails, they should hear about it
    // instead of discovering later that the same answer is back in their lap.
    if (dto.remember) {
      if (dto.decision !== 'ACCEPTED') {
        throw new BadRequestException('Запомнить можно только засчитанный ответ');
      }
      remembered = await this.variants.remember(
        pending[0].questionId,
        pending[0].answerText,
        judgeId,
        dto.language,
      );
    }

    // Sequential on purpose: the synchronized reveal fires when every active
    // player has been ruled on, and it counts participants from the database.
    // Running these in parallel races that count against itself.
    for (const answer of pending) {
      try {
        const result = await this.judge(
          { answerId: answer.id, decision: dto.decision, reasonCode: dto.reasonCode } as JudgeAnswerDto,
          judgeId,
        );
        decided.push({
          answerId: answer.id,
          userId: answer.userId,
          scoreUser: result.score.user,
          scoreSystem: result.score.system,
        });
      } catch (err: any) {
        failed.push({ answerId: answer.id, error: err?.message ?? 'не удалось оценить' });
      }
    }

    // Решение могло оказаться последним в турнире: играть больше некому.
    // Проверка дешёвая и идемпотентная — три счёта по индексу, — и делает
    // она ровно то же, что кнопка ведущего.
    if (answers.length) {
      await this.tournaments.finishIfNobodyLeft(answers[0].tournamentId);
    }

    return { decided, skipped, failed, remembered };
  }

  /**
   * Accept an answer that matches the question's reference answer exactly,
   * without a human.
   *
   * The boundary, and why it is where it is: only acceptance is ever
   * automatic, and only on an exact match once case, spacing, ё and the
   * writing of numbers are set aside. A wrong automatic acceptance is visible
   * to the host in the list, labelled as automatic, and undone with one
   * click. A wrong automatic rejection takes a point from somebody who
   * answered correctly and is noticed much later, if at all — so rejection
   * stays with the host, except for the empty answers the clock rules on.
   *
   * It is recorded under the tournament's host, the same choice the automatic
   * rejections make, with `EXACT_MATCH` as the reason — which is what tells
   * the screen to label it and what makes it countable afterwards.
   *
   * Nothing about this reaches the player: the ruling is emitted to the
   * host's room only, and the answer itself is not revealed until everybody
   * has been judged. A player who answers correctly learns nothing early.
   */
  async autoAcceptIfExact(answerId: string): Promise<{ accepted: boolean }> {
    if (!autoAcceptEnabled()) return { accepted: false };

    const answer = await this.prisma.answer.findUnique({
      where: { id: answerId },
      include: { judgement: true },
    });
    if (!answer || answer.judgement || !answer.answerText.trim()) return { accepted: false };

    // The reference answers in every language, plus the variants the host has
    // taught this question. A variant is not a new kind of judgement — it
    // widens what counts as an exact match, which is why an answer accepted
    // because of one is recorded as the exact match it is.
    const references = await this.variants.referencesFor(answer.questionId);
    if (!matchesReference(answer.answerText, references)) return { accepted: false };

    const tournament = await this.prisma.tournament.findUnique({
      where: { id: answer.tournamentId },
      select: { createdBy: true },
    });

    await this.judge(
      {
        answerId,
        decision: 'ACCEPTED',
        reasonCode: EXACT_MATCH_REASON,
      } as JudgeAnswerDto,
      tournament?.createdBy ?? answer.userId,
    );

    return { accepted: true };
  }

  // ─── Achievements earned by this ruling ─────────
  private async awardAchievements(
    userId: string,
    tournamentId: string,
    ctx: {
      decision: string;
      currentStreak: number;
      totalAnswered: number;
      matchStatus: string;
      scoreUser: number;
      scoreSystem: number;
      answeredDuringReading?: boolean;
    },
  ) {
    if (ctx.decision === 'ACCEPTED') {
      await this.achievements.onAnswerAccepted(userId, ctx.currentStreak);
      // "Быстрая рука" — answered before the clock even started, and was right.
      if (ctx.answeredDuringReading) {
        await this.achievements.grant(userId, 'quick_draw');
      }
    }
    // "Проба пера" is about the very first answer ever. Counting it from a
    // streak of 1 would be a different thing entirely.
    if (ctx.totalAnswered === 1) {
      await this.achievements.grant(userId, 'first_answer');
    }

    if (!isMatchOver(ctx.matchStatus)) return;

    if (ctx.matchStatus === 'WON') {
      // A score of 12:11 is only reachable from 11:11, so this win came down
      // to the final question.
      const wasDecisive = wasDecisiveWin(ctx.scoreUser, ctx.scoreSystem);
      await this.achievements.onTournamentWon(userId, wasDecisive);
    }

    // Accuracy is judged per tournament, so it is counted from this match's
    // judgements rather than from lifetime statistics.
    const judged = await this.prisma.judgement.findMany({
      where: { answer: { userId, tournamentId } },
      select: { decision: true },
    });
    const accepted = judged.filter((j) => j.decision === 'ACCEPTED').length;
    await this.achievements.onTournamentFinished(userId, accepted, judged.length);
  }

  // ─── Admin: Undo a judgement ──────────────────
  async undoJudgement(judgementId: string) {
    const judgement = await this.prisma.judgement.findUnique({
      where: { id: judgementId },
      include: { answer: true },
    });
    if (!judgement) throw new NotFoundException('Judgement not found');

    const userId = judgement.answer.userId;
    const tournamentId = judgement.answer.tournamentId;

    const participant = await this.prisma.tournamentParticipant.findUnique({
      where: { userId_tournamentId: { userId, tournamentId } },
    });
    if (!participant) throw new NotFoundException('Participant not found');

    // Reverse the score this judgement contributed.
    let scoreUser = participant.currentScoreUser;
    let scoreSystem = participant.currentScoreSystem;
    if (judgement.decision === 'ACCEPTED') {
      scoreUser = Math.max(0, scoreUser - 1);
    } else {
      scoreSystem = Math.max(0, scoreSystem - 1);
    }

    // The match may or may not still be over after the reversal — derive it
    // rather than assuming PLAYING, which used to resurrect finished matches.
    const matchStatus = deriveMatchStatus(scoreUser, scoreSystem);
    const isOver = isMatchOver(matchStatus);

    // Delete + score update must not half-apply.
    await this.prisma.$transaction([
      this.prisma.judgement.delete({ where: { id: judgementId } }),
      this.prisma.tournamentParticipant.update({
        where: { id: participant.id },
        data: {
          currentScoreUser: scoreUser,
          currentScoreSystem: scoreSystem,
          matchStatus: matchStatus as any,
          finishedAt: isOver ? participant.finishedAt ?? new Date() : null,
        },
      }),
    ]);

    // Rebuild stats from what is left. Runs after the transaction so it sees
    // the deleted judgement and the corrected participant row.
    const stats = await this.playerStats.recalculate(userId);

    // Emit updated score (admin only — UNDO bypasses player buffer)
    this.realtime.adminOnlyJudgement(tournamentId, {
      userId,
      answerId: judgement.answer.id,
      decision: 'UNDO',
      correctAnswer: '',
      scoreUser, scoreSystem,
      matchStatus,
    });

    return { undone: true, scoreUser, scoreSystem, matchStatus, stats };
  }

  // ─── Admin: Get all judgements for a tournament ──
  async getTournamentJudgements(tournamentId: string) {
    return this.prisma.judgement.findMany({
      where: { answer: { tournamentId } },
      include: {
        answer: {
          include: {
            user: {
              include: { profile: { select: { nickname: true } } },
            },
            question: {
              include: { localizations: true },
            },
          },
        },
      },
      orderBy: { judgedAt: 'desc' },
    });
  }
}
