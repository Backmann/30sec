import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { JudgementsService } from '../judgements/judgements.service';
import { answeredDuringReading } from '../common/game-rules';
import { SubmitAnswerDto } from './dto/submit-answer.dto';

@Injectable()
export class AnswersService {
  private readonly logger = new Logger(AnswersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly judgements: JudgementsService,
  ) {}

  // ─── Player: Submit answer ────────────────────
  async submit(dto: SubmitAnswerDto, userId: string) {
    // Check tournament is LIVE
    const tournament = await this.prisma.tournament.findUnique({
      where: { id: dto.tournamentId },
    });
    if (!tournament) throw new NotFoundException('Турнир не найден');
    if (tournament.status !== 'LIVE') {
      throw new BadRequestException('Турнир не активен');
    }

    // Check user is participant
    const participant = await this.prisma.tournamentParticipant.findUnique({
      where: {
        userId_tournamentId: { userId, tournamentId: dto.tournamentId },
      },
    });
    if (!participant) throw new ForbiddenException('Вы не участник этого турнира');

    // Check match not already finished
    if (participant.matchStatus === 'WON' || participant.matchStatus === 'LOST' || participant.matchStatus === 'FINISHED') {
      throw new BadRequestException('Ваш матч уже завершён');
    }

    // Check not already answered
    const existing = await this.prisma.answer.findUnique({
      where: {
        tournamentId_questionId_userId: {
          tournamentId: dto.tournamentId,
          questionId: dto.questionId,
          userId,
        },
      },
    });
    if (existing) throw new BadRequestException('Вы уже ответили на этот вопрос');

    // Answering is not gated by phase — a player may reply while the question
    // is still being read, before the clock starts. That earns "Быстрая рука",
    // but only the judge can say whether the answer was right, so the fact is
    // recorded here and acted on at judging time.
    const gameState = this.realtime.getGameState(dto.tournamentId);
    const duringReading = answeredDuringReading(Date.now(), gameState, dto.questionId);

    // Create answer
    const answer = await this.prisma.answer.create({
      data: {
        userId,
        tournamentId: dto.tournamentId,
        questionId: dto.questionId,
        answerText: dto.answerText.trim().substring(0, 50),
        answeredDuringReading: duringReading,
      },
    });

    // Update participant status to PLAYING
    if (participant.matchStatus === 'REGISTERED') {
      await this.prisma.tournamentParticipant.update({
        where: { id: participant.id },
        data: { matchStatus: 'PLAYING' },
      });
    }

    // Emit to admin
    const profile = await this.prisma.profile.findUnique({ where: { userId } });
    this.realtime.answerSubmitted(dto.tournamentId, {
      answerId: answer.id,
      userId,
      nickname: profile?.nickname || 'unknown',
      answerText: answer.answerText,
    });

    // An answer that matches the reference exactly is accepted here, without
    // waiting for the host. Nothing of it reaches this response or the
    // player's screen: the ruling goes to the host's room only, and the
    // answer is not revealed to anybody until everyone has been judged. A
    // player who guessed right must not be able to tell from the reply that
    // they did, while the others are still thinking.
    //
    // Last, and unable to fail the submission: a player's answer is recorded
    // whatever happens here. The host still sees the answer and can rule on
    // it by hand, which is exactly today's behaviour.
    try {
      await this.judgements.autoAcceptIfExact(answer.id);
    } catch (err: any) {
      this.logger.warn(`Автоприём не сработал для ответа ${answer.id}: ${err?.message}`);
    }

    return { id: answer.id, answerText: answer.answerText, submittedAt: answer.submittedAt };
  }

  // ─── Admin: Get answers for a question in tournament ──
  async getAnswersForQuestion(tournamentId: string, questionId: string) {
    return this.prisma.answer.findMany({
      where: { tournamentId, questionId },
      include: {
        user: {
          include: {
            profile: { select: { nickname: true, flagCode: true } },
          },
        },
        judgement: true,
        aiAssist: true,
      },
      orderBy: { submittedAt: 'asc' },
    });
  }

  // ─── Player: Get my answers in tournament ─────
  //
  // `include: { localizations: true }` used to mean the whole row, and that
  // row carries correct_answer_localized. A player who answered in the first
  // seconds of the reading phase could call this and read the answer while
  // everyone else was still thinking — and tell them.
  //
  // The columns are now named one by one. A `select` that lists what a screen
  // needs cannot grow a secret later the way an `include` can; the answer
  // itself belongs to the profile history, where it is shown for matches that
  // have finished.
  async getMyAnswers(tournamentId: string, userId: string) {
    return this.prisma.answer.findMany({
      where: { tournamentId, userId },
      include: {
        judgement: true,
        question: {
          select: {
            id: true,
            category: true,
            localizations: { select: { language: true, questionText: true } },
          },
        },
      },
      orderBy: { submittedAt: 'asc' },
    });
  }
}
