import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { NotificationsService } from '../notifications/notifications.service';
import { QueueService } from '../queues/queue.service';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { UpdateTournamentDto } from './dto/update-tournament.dto';
import { PlayerStatsService } from '../player-stats/player-stats.service';

import { QUESTIONS_PER_TOURNAMENT, derivePhase } from '../common/game-rules';
import { mayRevealCorrectAnswer, maySeeAnswers } from '../common/answer-disclosure';
import { EXACT_MATCH_REASON } from '../common/answer-matching';
import { groupAnswers, judgingLoad } from '../common/answer-grouping';
import { AnswerVariantsService } from '../answer-variants/answer-variants.service';

const RQ = QUESTIONS_PER_TOURNAMENT;

const TEST_QUESTIONS = [
  { ru: ['Какое число следует: 2, 4, 8, 16, ?', '32'], de: ['Welche Zahl folgt: 2, 4, 8, 16, ?', '32'], en: ['What number follows: 2, 4, 8, 16, ?', '32'] },
  { ru: ['Столица Франции?', 'Париж'], de: ['Hauptstadt von Frankreich?', 'Paris'], en: ['Capital of France?', 'Paris'] },
  { ru: ['Сколько будет 7 × 8?', '56'], de: ['Wie viel ist 7 × 8?', '56'], en: ['What is 7 × 8?', '56'] },
  { ru: ['Какой газ мы вдыхаем?', 'Кислород'], de: ['Welches Gas atmen wir ein?', 'Sauerstoff'], en: ['What gas do we breathe?', 'Oxygen'] },
  { ru: ['Сколько планет в Солнечной системе?', '8'], de: ['Wie viele Planeten hat unser Sonnensystem?', '8'], en: ['How many planets in the Solar System?', '8'] },
  { ru: ['Кто написал «Войну и мир»?', 'Толстой'], de: ['Wer schrieb "Krieg und Frieden"?', 'Tolstoi'], en: ['Who wrote "War and Peace"?', 'Tolstoy'] },
  { ru: ['Химический символ воды?', 'H2O'], de: ['Chemisches Symbol für Wasser?', 'H2O'], en: ['Chemical symbol for water?', 'H2O'] },
  { ru: ['В каком году началась Вторая мировая война?', '1939'], de: ['In welchem Jahr begann der 2. Weltkrieg?', '1939'], en: ['What year did WWII start?', '1939'] },
  { ru: ['Самая длинная река в мире?', 'Нил'], de: ['Längster Fluss der Welt?', 'Nil'], en: ['Longest river in the world?', 'Nile'] },
  { ru: ['Столица Германии?', 'Берлин'], de: ['Hauptstadt von Deutschland?', 'Berlin'], en: ['Capital of Germany?', 'Berlin'] },
  { ru: ['Сколько секунд в минуте?', '60'], de: ['Wie viele Sekunden hat eine Minute?', '60'], en: ['How many seconds in a minute?', '60'] },
  { ru: ['Какой элемент обозначается Fe?', 'Железо'], de: ['Welches Element hat das Symbol Fe?', 'Eisen'], en: ['What element is Fe?', 'Iron'] },
  { ru: ['Кто изобрёл телефон?', 'Белл'], de: ['Wer erfand das Telefon?', 'Bell'], en: ['Who invented the telephone?', 'Bell'] },
  { ru: ['Сколько материков на Земле?', '6'], de: ['Wie viele Kontinente gibt es?', '6'], en: ['How many continents on Earth?', '6'] },
  { ru: ['Самое большое млекопитающее?', 'Кит'], de: ['Größtes Säugetier?', 'Blauwal'], en: ['Largest mammal?', 'Blue whale'] },
  { ru: ['Корень из 144?', '12'], de: ['Wurzel aus 144?', '12'], en: ['Square root of 144?', '12'] },
  { ru: ['В каком городе Эйфелева башня?', 'Париж'], de: ['In welcher Stadt steht der Eiffelturm?', 'Paris'], en: ['What city is the Eiffel Tower in?', 'Paris'] },
  { ru: ['Сколько хромосом у человека?', '46'], de: ['Wie viele Chromosomen hat der Mensch?', '46'], en: ['How many chromosomes do humans have?', '46'] },
  { ru: ['Скорость света км/с (округлённо)?', '300000'], de: ['Lichtgeschwindigkeit km/s (gerundet)?', '300000'], en: ['Speed of light km/s (rounded)?', '300000'] },
  { ru: ['Столица Японии?', 'Токио'], de: ['Hauptstadt von Japan?', 'Tokio'], en: ['Capital of Japan?', 'Tokyo'] },
  { ru: ['Формула Пифагора: a² + b² = ?', 'c²'], de: ['Satz des Pythagoras: a² + b² = ?', 'c²'], en: ['Pythagorean theorem: a² + b² = ?', 'c²'] },
  { ru: ['Кто нарисовал «Мону Лизу»?', 'Да Винчи'], de: ['Wer malte die Mona Lisa?', 'Da Vinci'], en: ['Who painted the Mona Lisa?', 'Da Vinci'] },
  { ru: ['Сколько нот в октаве?', '7'], de: ['Wie viele Noten hat eine Oktave?', '7'], en: ['How many notes in an octave?', '7'] },
];

@Injectable()
export class TournamentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly queue: QueueService,
    private readonly playerStats: PlayerStatsService,
    private readonly variants: AnswerVariantsService,
  ) {}

  // Helper: notify user in-app + email
  private async notifyUser(userId: string, title: string, body: string, sendEmail = true) {
    await this.notifications.create(userId, { type: 'TOURNAMENT', title, body, channel: 'IN_APP' });
    if (sendEmail) {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { profile: true } });
      if (user) {
        await this.queue.queueEmail({
          type: 'notification',
          to: user.email,
          language: user.profile?.language || 'ru',
          data: { title, body },
        });
      }
    }
  }

  async create(dto: CreateTournamentDto, adminId: string) {
    if (!dto.startAt) throw new BadRequestException('Укажите дату и время старта');
    const t = await this.prisma.tournament.create({
      // maxPlayers used to be hardcoded to null, so the field existed in the
      // API and did nothing. It is optional: left unset, the tournament has no
      // cap, which is the behaviour everything relied on.
      data: { title: dto.title, type: dto.type, theme: dto.theme || null, startAt: new Date(dto.startAt), maxPlayers: dto.maxPlayers ?? null, createdBy: adminId },
    });

    // Schedule 15-min reminder
    if (t.startAt) {
      await this.queue.scheduleTournamentReminder(t.id, t.startAt);
    }

    this.realtime.broadcastTournamentListUpdate();
    return t;
  }

  async update(id: string, dto: UpdateTournamentDto) {
    const t = await this.prisma.tournament.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Не найден');
    if (t.status === 'LIVE') throw new BadRequestException('Нельзя редактировать запущенный');
    if (t.status === 'FINISHED') throw new BadRequestException('Нельзя редактировать завершённый');
    const u = await this.prisma.tournament.update({
      where: { id }, data: { title: dto.title ?? undefined, theme: dto.theme ?? undefined, startAt: dto.startAt ? new Date(dto.startAt) : undefined, status: dto.status ?? undefined },
    });

    // Re-schedule reminder if startAt was updated
    if (dto.startAt && u.startAt) {
      await this.queue.scheduleTournamentReminder(u.id, u.startAt);
    }

    this.realtime.broadcastTournamentListUpdate();
    return u;
  }

  async start(id: string) {
    const t = await this.prisma.tournament.findUnique({ where: { id }, include: { tournamentQuestions: true, participants: true } });
    if (!t) throw new NotFoundException('Не найден');
    if (t.status === 'LIVE') throw new BadRequestException('Уже идёт');
    if (t.status === 'FINISHED') throw new BadRequestException('Уже завершён');
    if (t.tournamentQuestions.length < RQ) throw new BadRequestException(`Нужно ${RQ} вопросов. Сейчас: ${t.tournamentQuestions.length}`);
    if (t.startAt && new Date() < new Date(t.startAt)) throw new BadRequestException('Время старта ещё не наступило');
    if (t.participants.filter(p => p.matchStatus === 'APPROVED').length === 0) throw new BadRequestException('Нет одобренных участников');

    const u = await this.prisma.tournament.update({ where: { id }, data: { status: 'LIVE', startAt: new Date() } });
    await this.queue.cancelTournamentReminder(id);
    // Set approved participants to PLAYING
    await this.prisma.tournamentParticipant.updateMany({ where: { tournamentId: id, matchStatus: 'APPROVED' }, data: { matchStatus: 'PLAYING' } });

    // Notify all participants that tournament started
    const playingParticipants = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId: id, matchStatus: 'PLAYING' },
      select: { userId: true },
    });
    for (const p of playingParticipants) {
      await this.notifyUser(
        p.userId,
        'Турнир начался! 🎮',
        `Турнир "${u.title}" только что стартовал. Заходите играть прямо сейчас!`,
      );
    }

    this.realtime.tournamentStarted(id, { title: u.title, type: u.type });
    this.realtime.broadcastTournamentListUpdate();
    return u;
  }

  async finish(id: string) {
    const t = await this.prisma.tournament.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Не найден');
    const u = await this.prisma.tournament.update({ where: { id }, data: { status: 'FINISHED', endAt: new Date() } });
    // Return unused questions back to library (delete tournament_questions where isUsed=false)
    await this.prisma.tournamentQuestion.deleteMany({
      where: { tournamentId: id, isUsed: false },
    });

    // Notify all participants about tournament end + invite to vote
    const participants = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId: id, matchStatus: { in: ['PLAYING', 'WON', 'LOST', 'FINISHED'] } },
      select: { userId: true },
    });
    for (const p of participants) {
      await this.notifyUser(
        p.userId,
        'Турнир завершён 🏆',
        `Турнир "${u.title}" завершён. У вас 48 часов, чтобы проголосовать за лучший вопрос! ⭐`,
      );
    }

    this.realtime.tournamentFinished(id);
    this.realtime.broadcastTournamentListUpdate();
    return u;
  }

  /**
   * Ends a tournament that has nobody left to play it.
   *
   * Found by the first full rehearsal on the live server, 01.12.2026. By the
   * nineteenth question every one of the eight players had finished — won or
   * lost — and the tournament went on regardless: the host could launch
   * question after question into an empty room, and each one honestly sat out
   * its full thirty seconds. The match ended only because something pressed
   * "finish".
   *
   * FINISHED was set in exactly one place, the host's own button, so a
   * tournament nobody ends stays live for good. A host who closes the laptop
   * after the last player is out leaves it running on the site.
   *
   * Deliberately NOT a reason to finish: a tournament with no participants at
   * all. That one is waiting for people to arrive, not one everybody has left.
   *
   * Returns whether it actually finished, so the caller can say so.
   */
  async finishIfNobodyLeft(id: string): Promise<boolean> {
    const t = await this.prisma.tournament.findUnique({
      where: { id },
      select: { status: true },
    });
    if (t?.status !== 'LIVE') return false;

    const [total, active] = await Promise.all([
      this.prisma.tournamentParticipant.count({ where: { tournamentId: id } }),
      this.prisma.tournamentParticipant.count({
        where: { tournamentId: id, matchStatus: { in: ['PLAYING', 'APPROVED'] } },
      }),
    ]);
    if (total === 0 || active > 0) return false;

    // The same finish the host's button calls, not a second version of it:
    // the unused questions go back to the library, the players are told, and
    // every screen hears about it.
    await this.finish(id);
    return true;
  }

  async remove(id: string) {
    const t = await this.prisma.tournament.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Не найден');
    if (t.status === 'LIVE') throw new BadRequestException('Нельзя удалить активный');

    // Capture who took part BEFORE the rows disappear — their stats are derived
    // from answers and judgements, so deleting a tournament changes them.
    // Skipping this is what left players with counters no data could support.
    const affected = await this.prisma.tournamentParticipant.findMany({
      where: { tournamentId: id },
      select: { userId: true },
    });

    await this.queue.cancelTournamentReminder(id);
    await this.prisma.tournamentQuestion.deleteMany({ where: { tournamentId: id } });
    await this.prisma.judgement.deleteMany({ where: { answer: { tournamentId: id } } });
    await this.prisma.answer.deleteMany({ where: { tournamentId: id } });
    await this.prisma.tournamentParticipant.deleteMany({ where: { tournamentId: id } });
    await this.prisma.questionVote.deleteMany({ where: { tournamentId: id } });
    await this.prisma.spectatorAnswer.deleteMany({ where: { tournamentId: id } });
    await this.prisma.tournament.delete({ where: { id } });

    await this.playerStats.recalculateMany(affected.map(p => p.userId));

    this.realtime.broadcastTournamentListUpdate();
    return { deleted: true, statsRecalculated: affected.length };
  }

  // Player applies to join (status: PENDING)
  async join(tournamentId: string, userId: string) {
    const t = await this.prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!t) throw new NotFoundException('Не найден');
    if (t.status === 'FINISHED') throw new BadRequestException('Турнир завершён');

    const existing = await this.prisma.tournamentParticipant.findUnique({
      where: { userId_tournamentId: { userId, tournamentId } },
    });
    if (existing) return existing;

    // Respect the cap when one is set. Rejected applicants do not occupy a
    // seat; everyone else does, including those still awaiting a decision —
    // otherwise a queue of pending applications could quietly overfill it.
    if (t.maxPlayers !== null && t.maxPlayers !== undefined) {
      const taken = await this.prisma.tournamentParticipant.count({
        where: { tournamentId, matchStatus: { not: 'REJECTED' } },
      });
      if (taken >= t.maxPlayers) {
        throw new BadRequestException('Мест в этом турнире больше нет');
      }
    }

    const participant = await this.prisma.tournamentParticipant.create({
      data: { userId, tournamentId, matchStatus: 'PENDING' },
    });

    // Notify admins about new application (in-app only, no email spam)
    const admins = await this.prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPERADMIN'] }, isActive: true },
      select: { id: true },
    });
    const applicant = await this.prisma.profile.findUnique({ where: { userId }, select: { nickname: true } });
    for (const admin of admins) {
      await this.notifications.create(admin.id, {
        type: 'ADMIN_APPLICATION',
        title: 'Новая заявка на турнир',
        body: `${applicant?.nickname || 'Игрок'} подал заявку на "${t.title}"`,
        channel: 'IN_APP',
      });
    }

    this.realtime.broadcastTournamentListUpdate();
    return participant;
  }

  // Admin approves participant
  async approveParticipant(participantId: string) {
    const p = await this.prisma.tournamentParticipant.findUnique({
      where: { id: participantId },
      include: { tournament: { select: { title: true } } },
    });
    if (!p) throw new NotFoundException('Участник не найден');

    // Idempotency: skip if already approved (prevents duplicate notifications on double-click)
    if (p.matchStatus === 'APPROVED') return p;

    const updated = await this.prisma.tournamentParticipant.update({ where: { id: participantId }, data: { matchStatus: 'APPROVED' } });

    await this.notifyUser(
      p.userId,
      'Заявка одобрена ✓',
      `Вы допущены к турниру "${p.tournament.title}". Ждём вас на старте!`,
    );

    return updated;
  }

  // Admin rejects participant
  async rejectParticipant(participantId: string) {
    const p = await this.prisma.tournamentParticipant.findUnique({
      where: { id: participantId },
      include: { tournament: { select: { title: true } } },
    });
    if (!p) throw new NotFoundException('Участник не найден');

    // Idempotency: skip if already rejected
    if (p.matchStatus === 'REJECTED') return p;

    const updated = await this.prisma.tournamentParticipant.update({ where: { id: participantId }, data: { matchStatus: 'REJECTED' } });

    await this.notifyUser(
      p.userId,
      'Заявка отклонена',
      `К сожалению, ваша заявка на турнир "${p.tournament.title}" была отклонена. Не расстраивайтесь, попробуйте другие турниры!`,
    );

    return updated;
  }

  async launchNextQuestion(tournamentId: string) {
    const t = await this.prisma.tournament.findUnique({ where: { id: tournamentId } });
    if (!t) throw new NotFoundException('Не найден');
    if (t.status !== 'LIVE') throw new BadRequestException('Турнир не активен');

    // Nobody left to play it: end the tournament instead of asking a question
    // of an empty room. The rehearsal did exactly that five times in a row,
    // fifty seconds each, and the only thing that stopped it was the end of
    // the question pool.
    if (await this.finishIfNobodyLeft(tournamentId)) {
      throw new BadRequestException('Все игроки закончили — турнир завершён.');
    }

    // A question that is still open must not be launched over.
    //
    // Found by the end-to-end match test, which did it by accident and then
    // could not explain the missing reveal. questionStarted() re-arms the
    // timers and wipes the pending-reveal buffer, so the question underneath
    // is abandoned where it stands: nobody who had not answered yet is ruled
    // against, no reveal reaches anyone, and the scoreboard quietly stops
    // matching the questions that were asked. In a live match that is one
    // impatient click on "launch", and nothing on screen says what happened.
    //
    // Judging is deliberately not a reason to refuse — the host may well be
    // still ruling on the last question when they start the next one.
    // "Open" is both halves: the clock has not run out AND the question has
    // not already been closed early by its reveal. Without the second half
    // the host is locked out of their own match for the rest of a window that
    // everybody has already finished with.
    const current = this.realtime.getGameState(tournamentId);
    if (current && current.phase !== 'locked') {
      const { phase } = derivePhase(Date.now(), current);
      if (phase === 'reading' || phase === 'answering') {
        throw new BadRequestException(
          'Текущий вопрос ещё идёт. Дождитесь окончания времени на ответ.',
        );
      }
    }

    const next = await this.prisma.tournamentQuestion.findFirst({
      where: { tournamentId, isUsed: false }, orderBy: { orderIndex: 'asc' },
      include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } },
    });
    if (!next) throw new BadRequestException('Вопросы закончились');

    await this.prisma.tournamentQuestion.update({ where: { id: next.id }, data: { isUsed: true } });

    this.realtime.questionStarted(tournamentId, {
      tournamentQuestionId: next.id, questionId: next.question.id, orderIndex: next.orderIndex,
      category: next.question.category,
      localizations: next.question.localizations.map(l => ({ language: l.language, questionText: l.questionText })),
      questionImages: (next.question as any).questionImages || [],
    });

    return { launched: true, orderIndex: next.orderIndex, questionId: next.question.id, tournamentQuestionId: next.id };
  }

  // Fill 23 test questions for quick testing
  async fillTestQuestions(tournamentId: string, adminId: string) {
    const t = await this.prisma.tournament.findUnique({ where: { id: tournamentId }, include: { tournamentQuestions: true } });
    if (!t) throw new NotFoundException('Не найден');

    const existing = t.tournamentQuestions.length;
    const needed = RQ - existing;
    if (needed <= 0) throw new BadRequestException(`Уже есть ${existing} вопросов`);

    let added = 0;
    for (let i = 0; i < Math.min(needed, TEST_QUESTIONS.length); i++) {
      const tq = TEST_QUESTIONS[(existing + i) % TEST_QUESTIONS.length];
      const locs: any[] = [];
      if (tq.ru) locs.push({ language: 'ru', questionText: tq.ru[0], correctAnswerLocalized: tq.ru[1] });
      if (tq.de) locs.push({ language: 'de', questionText: tq.de[0], correctAnswerLocalized: tq.de[1] });
      if (tq.en) locs.push({ language: 'en', questionText: tq.en[0], correctAnswerLocalized: tq.en[1] });

      // theme 'TEST' marks these as scaffolding, not library material.
      // Four of them once ended up ACTIVE in the real question bank with no way
      // to tell them apart. Clean them out with:
      //   DELETE FROM questions WHERE theme = 'TEST';
      const q = await this.prisma.question.create({
        data: {
          category: 'LOGIC',
          theme: 'TEST',
          status: 'DRAFT',
          createdBy: adminId,
          localizations: { create: locs },
        },
      });
      await this.prisma.tournamentQuestion.create({
        data: { tournamentId, questionId: q.id, orderIndex: existing + i },
      });
      added++;
    }

    this.realtime.broadcastTournamentListUpdate();
    return { added, total: existing + added };
  }


  // Remove correct answers from questions unless user is admin
  /**
   * Removes the question pool from a tournament shown to a player.
   *
   * This used to blank out `correctAnswerLocalized` and nothing else, which
   * left the far bigger half of the secret in place: every question's TEXT,
   * and `answerImages` — the pictures of the answer, which for an illustrated
   * question are the answer. So any signed-in account could read the whole
   * pool of a tournament before it started, questions and answers both.
   *
   * Blanking more fields would only have moved the line. A player's screen
   * has no use for the pool at all: the game page reads status, title, startAt
   * and participants, and the question arrives over the socket when the host
   * launches it. So the pool does not travel — only its size, which is what a
   * progress indicator wants.
   */
  private sanitizeQuestions(tournamentData: any, isAdmin: boolean) {
    if (isAdmin) return tournamentData;
    if (tournamentData.tournamentQuestions) {
      return {
        ...tournamentData,
        questionsCount: tournamentData.tournamentQuestions.length,
        tournamentQuestions: [],
      };
    }
    return tournamentData;
  }

  async findAll(userId: string, status?: string) {
    const where = status ? { status: status as any } : {};
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPERADMIN';
    const tournaments = await this.prisma.tournament.findMany({
      where, orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { participants: true } },
        participants: { include: { user: { include: { profile: { select: { nickname: true } } } } } },
        tournamentQuestions: { orderBy: { orderIndex: 'asc' }, include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } } },
      },
    });
    return tournaments.map(t => this.sanitizeQuestions(t, isAdmin));
  }

  async findOne(id: string, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPERADMIN';
    const t = await this.prisma.tournament.findUnique({
      where: { id },
      include: {
        participants: { include: { user: { include: { profile: { select: { nickname: true, flagCode: true } } } } }, orderBy: { currentScoreUser: 'desc' } },
        tournamentQuestions: { orderBy: { orderIndex: 'asc' }, include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } } },
        _count: { select: { participants: true } },
      },
    });
    if (!t) throw new NotFoundException('Не найден');
    return this.sanitizeQuestions(t, isAdmin);
  }

  // ─── Live broadcast state for admin's live observation page ─────
  async getLiveState(tournamentId: string, userId: string) {
    // The permission is on the endpoint (@Roles) — this is the second lock,
    // and it must be the SAME lock. It used to be a hand-written copy listing
    // ADMIN and SUPERADMIN, so when JUDGE was added to the decorator on
    // 30.11.2026 a judge reached the handler and was turned away here with
    // "Not found": the role was open, the door was not, and the error blamed
    // a missing tournament. Asking maySeeAnswers keeps the question in one
    // place — the same list that decides who may see an answer at all.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    if (!maySeeAnswers(user?.role)) throw new NotFoundException('Not found');

    const tournament = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        tournamentQuestions: {
          orderBy: { orderIndex: 'asc' },
          include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } },
        },
        participants: {
          where: { matchStatus: { in: ['APPROVED', 'PLAYING', 'WON', 'LOST', 'FINISHED'] } },
          include: {
            user: { include: { profile: { select: { nickname: true, countryCode: true, flagCode: true } } } },
          },
          orderBy: { currentScoreUser: 'desc' },
        },
      },
    });
    if (!tournament) throw new NotFoundException('Tournament not found');

    const currentTQ = tournament.tournamentQuestions.filter(tq => tq.isUsed).pop();
    const totalQuestions = tournament.tournamentQuestions.length;
    const currentQuestionNumber = tournament.tournamentQuestions.filter(tq => tq.isUsed).length;
    const remainingQuestions = totalQuestions - currentQuestionNumber;

    // Live phase + timer from realtime gateway
    const gameState = this.realtime.getGameState(tournamentId);
    const { phase, timerSeconds } = derivePhase(Date.now(), gameState);

    // Get all answers for current question (for judging)
    let currentAnswers: any[] = [];
    // The same answers, grouped: distinct answers with the players behind
    // them, so one decision settles everybody who typed the same thing.
    // `currentAnswers` stays exactly as it was — the host's screen is still
    // built on it, and a screen and an API that change in the same deploy are
    // two chances to be wrong instead of one.
    let answerGroups: any[] = [];
    let judging = { answers: 0, groups: 0, pendingGroups: 0, saved: 0 };
    if (currentTQ) {
      const answers = await this.prisma.answer.findMany({
        where: { tournamentId, questionId: currentTQ.questionId },
        include: {
          user: { include: { profile: { select: { nickname: true, countryCode: true, flagCode: true } } } },
          judgement: true,
        },
        orderBy: { submittedAt: 'asc' },
      });
      currentAnswers = answers.map(a => ({
        id: a.id,
        userId: a.userId,
        nickname: a.user.profile?.nickname || 'Anonymous',
        countryCode: a.user.profile?.countryCode,
        flagCode: a.user.profile?.flagCode,
        answerText: a.answerText,
        submittedAt: a.submittedAt,
        judged: !!a.judgement,
        decision: a.judgement?.decision || null,
        reasonCode: a.judgement?.reasonCode || null,
        // Needed to take a decision back. Its absence is why the host's
        // "change decision" button could not work: with no judgement id on
        // the screen, it called the judging route again for an answer that
        // already had a ruling, which is refused with "Ответ уже оценён".
        judgementId: a.judgement?.id || null,
      }));

      // The reference answers plus the variants the host has taught this
      // question, so "совпал с эталоном" on the screen means the same thing
      // the automatic acceptance means.
      answerGroups = groupAnswers(
        currentAnswers,
        await this.variants.referencesFor(currentTQ.questionId),
        {
          autoReasonCode: EXACT_MATCH_REASON,
          // Same rule as the pushed view: frozen order while the question is
          // open, so the host's eye and the judging shortcut agree.
          stableOrder: phase === 'reading' || phase === 'answering',
        },
      );
      judging = judgingLoad(answerGroups);
    }

    // Spectator stats
    const spectatorCount = await this.prisma.spectatorAnswer.findMany({
      where: { tournamentId, questionId: currentTQ?.questionId },
      distinct: ['userId'],
    }).then(rows => rows.length);

    return {
      tournament: {
        id: tournament.id,
        title: tournament.title,
        type: tournament.type,
        status: tournament.status,
        startAt: tournament.startAt,
      },
      progress: {
        totalQuestions,
        currentQuestionNumber,
        remainingQuestions,
      },
      phase,
      timerSeconds,
      currentQuestion: currentTQ ? {
        tqId: currentTQ.id,
        questionId: currentTQ.questionId,
        orderIndex: currentTQ.orderIndex,
        localizations: currentTQ.question.localizations.map(l => ({
          language: l.language,
          questionText: l.questionText,
          correctAnswer: l.correctAnswerLocalized,
        })),
        questionImages: (currentTQ.question as any).questionImages || [],
        answerImages: (currentTQ.question as any).answerImages || [],
      } : null,
      participants: tournament.participants.map(p => ({
        id: p.id,
        userId: p.userId,
        nickname: p.user.profile?.nickname || 'Anonymous',
        countryCode: p.user.profile?.countryCode,
        flagCode: p.user.profile?.flagCode,
        scoreUser: p.currentScoreUser,
        scoreSystem: p.currentScoreSystem,
        matchStatus: p.matchStatus,
      })),
      currentAnswers,
      answerGroups,
      judging,
      spectatorCount,
    };
  }


  // ─── Public live state for OBS / stream viewers (no auth, no secrets) ──
  /** Public list of tournaments currently in LIVE status. Used by the
   * site-wide '🔴 идёт турнир' banner shown on every page. Returns minimal
   * data — no participants, no questions, no answers — anonymous OK. */
  async getActiveLive() {
    const list = await this.prisma.tournament.findMany({
      where: { status: 'LIVE' },
      select: { id: true, title: true, type: true },
      orderBy: { startAt: 'desc' },
      take: 5,
    });
    // Separate count query — keeps types simple and avoids Prisma select+_count edge cases.
    const counts = await Promise.all(
      list.map(t =>
        this.prisma.tournamentParticipant.count({ where: { tournamentId: t.id } })
      ),
    );
    return list.map((t, i) => ({
      id: t.id,
      title: t.title,
      type: t.type,
      playersCount: counts[i],
    }));
  }

  async getPublicLive(tournamentId: string) {
    const tournament = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        tournamentQuestions: {
          orderBy: { orderIndex: 'asc' },
          include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } },
        },
        participants: {
          where: { matchStatus: { in: ['APPROVED', 'PLAYING', 'WON', 'LOST', 'FINISHED'] } },
          include: {
            user: { include: { profile: { select: { nickname: true, countryCode: true, flagCode: true } } } },
          },
          orderBy: { currentScoreUser: 'desc' },
        },
      },
    });
    if (!tournament) throw new NotFoundException('Tournament not found');

    const currentTQ = tournament.tournamentQuestions.filter(tq => tq.isUsed).pop();
    const totalQuestions = tournament.tournamentQuestions.length;
    const currentQuestionNumber = tournament.tournamentQuestions.filter(tq => tq.isUsed).length;
    const remainingQuestions = totalQuestions - currentQuestionNumber;

    const gameState = this.realtime.getGameState(tournamentId);
    const { phase, timerSeconds } = derivePhase(Date.now(), gameState);

    // For public: only show answers after they are judged (no spoilers)
    let currentAnswers: any[] = [];
    if (currentTQ && phase === 'judging') {
      const answers = await this.prisma.answer.findMany({
        where: { tournamentId, questionId: currentTQ.questionId },
        include: {
          user: { include: { profile: { select: { nickname: true, flagCode: true } } } },
          judgement: true,
        },
        orderBy: { submittedAt: 'asc' },
      });
      currentAnswers = answers
        .filter(a => a.judgement) // only show ALREADY JUDGED answers
        .map(a => ({
          id: a.id,
          nickname: a.user.profile?.nickname || 'Anonymous',
          flagCode: a.user.profile?.flagCode || null,
          answerText: a.answerText,
          decision: a.judgement?.decision || null,
        }));
    }

    return {
      tournament: {
        id: tournament.id,
        title: tournament.title,
        status: tournament.status,
        startAt: tournament.startAt,
      },
      progress: { totalQuestions, currentQuestionNumber, remainingQuestions },
      phase,
      timerSeconds,
      currentQuestion: currentTQ ? {
        questionId: currentTQ.questionId,
        orderIndex: currentTQ.orderIndex,
        // NO correct answer for public feed
        localizations: currentTQ.question.localizations.map(l => ({
          language: l.language,
          questionText: l.questionText,
        })),
        questionImages: (currentTQ.question as any).questionImages || [],
        // Answer images only visible during judging (after reveal)
        answerImages: phase === 'judging' ? ((currentTQ.question as any).answerImages || []) : [],
      } : null,
      participants: tournament.participants.map(p => ({
        id: p.id,
        nickname: p.user.profile?.nickname || 'Anonymous',
        flagCode: p.user.profile?.flagCode || null,
        scoreUser: p.currentScoreUser,
        scoreSystem: p.currentScoreSystem,
        matchStatus: p.matchStatus,
      })),
      currentAnswers,
    };
  }

  async leaderboard(tid: string) {
    return this.prisma.tournamentParticipant.findMany({
      where: { tournamentId: tid }, orderBy: [{ currentScoreUser: 'desc' }, { currentScoreSystem: 'asc' }],
      include: { user: { include: { profile: { select: { nickname: true, flagCode: true, countryCode: true } } } } },
    });
  }

  /** Extends reading phase by N seconds. Returns true if extended, false if not in reading phase */
  extendReading(tournamentId: string, seconds: number = 10): boolean {
    return this.realtime.extendReading(tournamentId, seconds);
  }

  /**
   * Ends the answering window now. True when it did, false when the question
   * was not in its answering phase — which is the only case the host can
   * reach by mistake, and the one the screen must be able to explain.
   */
  closeAnsweringNow(tournamentId: string): boolean {
    return this.realtime.closeAnsweringNow(tournamentId);
  }

  /** Rich summary for admin post-match dashboard (FINISHED tournaments). Also works for LIVE/DRAFT. */
  async getAdminSummary(tournamentId: string) {
    const tournament = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        tournamentQuestions: {
          orderBy: { orderIndex: 'asc' },
          include: {
            question: {
              include: {
                localizations: true,
                questionImages: { orderBy: { orderIndex: 'asc' } },
                answerImages: { orderBy: { orderIndex: 'asc' } },
                creator: { include: { profile: { select: { nickname: true, flagCode: true } } } },
              },
            },
          },
        },
        participants: {
          include: {
            user: { include: { profile: { select: { nickname: true, flagCode: true, countryCode: true } } } },
          },
        },
      },
    });
    if (!tournament) throw new NotFoundException('Турнир не найден');

    // All answers for this tournament
    const allAnswers = await this.prisma.answer.findMany({
      where: { tournamentId },
      include: {
        user: { include: { profile: { select: { nickname: true, flagCode: true } } } },
        judgement: true,
      },
    });

    // Vote counts per question
    const voteGroups = await this.prisma.questionVote.groupBy({
      by: ['questionId'],
      where: { tournamentId },
      _count: { questionId: true },
    });
    const voteMap = new Map<string, number>();
    for (const v of voteGroups) voteMap.set(v.questionId, v._count.questionId);
    const totalVotes = Array.from(voteMap.values()).reduce((a, b) => a + b, 0);

    // Voting window state
    let votingOpen = false;
    let hoursLeft = 0;
    if (tournament.status === 'FINISHED' && tournament.endAt) {
      const hoursSinceEnd = (Date.now() - new Date(tournament.endAt).getTime()) / (1000 * 60 * 60);
      if (hoursSinceEnd < 48) {
        votingOpen = true;
        hoursLeft = Math.ceil(48 - hoursSinceEnd);
      }
    }

    const playedQuestions = tournament.tournamentQuestions.filter((tq: any) => tq.isUsed);
    const totalQuestions = tournament.tournamentQuestions.length;

    // Build per-question stats
    const questionsStats = playedQuestions.map((tq: any) => {
      const qAnswers = allAnswers.filter(a => a.questionId === tq.questionId);
      const accepted = qAnswers.filter(a => a.judgement?.decision === 'ACCEPTED');
      const rejected = qAnswers.filter(a => a.judgement?.decision === 'REJECTED');
      const noAnswer = tournament.participants.filter((p: any) =>
        ['PLAYING', 'WON', 'LOST', 'FINISHED'].includes(p.matchStatus) &&
        !qAnswers.some(a => a.userId === p.userId),
      );
      return {
        questionId: tq.questionId,
        orderIndex: tq.orderIndex,
        localizations: tq.question.localizations.map((l: any) => ({
          language: l.language,
          questionText: l.questionText,
          correctAnswer: l.correctAnswerLocalized,
        })),
        questionImages: tq.question.questionImages || [],
        answerImages: tq.question.answerImages || [],
        creator: tq.question.creator
          ? { nickname: tq.question.creator.profile?.nickname, flagCode: tq.question.creator.profile?.flagCode }
          : null,
        accepted: accepted.map(a => ({
          nickname: a.user.profile?.nickname,
          flagCode: a.user.profile?.flagCode,
          answerText: a.answerText,
        })),
        rejected: rejected.map(a => ({
          nickname: a.user.profile?.nickname,
          flagCode: a.user.profile?.flagCode,
          answerText: a.answerText,
        })),
        noAnswer: noAnswer.map((p: any) => ({
          nickname: p.user.profile?.nickname,
          flagCode: p.user.profile?.flagCode,
        })),
        votes: voteMap.get(tq.questionId) || 0,
      };
    });

    // Tournament-wide stats
    const totalAnswerAttempts = allAnswers.length;
    const totalCorrect = allAnswers.filter(a => a.judgement?.decision === 'ACCEPTED').length;
    const accuracyPercent = totalAnswerAttempts > 0 ? Math.round((totalCorrect / totalAnswerAttempts) * 100) : 0;

    // Duration
    let durationMinutes: number | null = null;
    if (tournament.endAt && tournament.startAt) {
      durationMinutes = Math.round(
        (new Date(tournament.endAt).getTime() - new Date(tournament.startAt).getTime()) / 60000,
      );
    }

    // Voting winners — all questions tied for first place (could be 1 or many)
    const sortedByVotes = [...questionsStats].sort((a, b) => b.votes - a.votes);
    const topVotes = sortedByVotes[0]?.votes || 0;
    const votingWinners = topVotes > 0 ? sortedByVotes.filter(q => q.votes === topVotes) : [];

    // Participants sorted by score
    const participants = tournament.participants
      .filter((p: any) => ['APPROVED', 'PLAYING', 'WON', 'LOST', 'FINISHED'].includes(p.matchStatus))
      .map((p: any) => {
        const myAnswers = allAnswers.filter(a => a.userId === p.userId);
        const myCorrect = myAnswers.filter(a => a.judgement?.decision === 'ACCEPTED').length;
        const myAttempts = myAnswers.length;
        return {
          id: p.id,
          userId: p.userId,
          nickname: p.user.profile?.nickname,
          flagCode: p.user.profile?.flagCode,
          countryCode: p.user.profile?.countryCode,
          scoreUser: p.currentScoreUser,
          scoreSystem: p.currentScoreSystem,
          matchStatus: p.matchStatus,
          answersGiven: myAttempts,
          answersCorrect: myCorrect,
          accuracyPercent: myAttempts > 0 ? Math.round((myCorrect / myAttempts) * 100) : 0,
        };
      })
      .sort((a: any, b: any) => b.scoreUser - a.scoreUser);

    const winner = participants.find((p: any) => p.matchStatus === 'WON') || null;
    const wasDecisive = participants.some((p: any) => p.scoreUser >= 11 && p.scoreSystem >= 11);

    return {
      id: tournament.id,
      title: tournament.title,
      status: tournament.status,
      startAt: tournament.startAt,
      endAt: tournament.endAt,
      durationMinutes,
      type: tournament.type,
      winner,
      wasDecisive,
      stats: {
        questionsPlayed: playedQuestions.length,
        questionsTotal: totalQuestions,
        participantsCount: participants.length,
        totalAnswerAttempts,
        totalCorrect,
        accuracyPercent,
      },
      voting: {
        open: votingOpen,
        hoursLeft,
        totalVotes,
        winners: votingWinners,
        topVotes,
      },
      participants,
      questions: questionsStats,
    };
  }

  async getCurrentQuestion(tid: string) {
    return this.prisma.tournamentQuestion.findFirst({
      where: { tournamentId: tid, isUsed: false }, orderBy: { orderIndex: 'asc' },
      include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } },
    });
  }

  async markQuestionUsed(tqId: string) {
    return this.prisma.tournamentQuestion.update({ where: { id: tqId }, data: { isUsed: true } });
  }

  // Get current game state for reconnect
  async getGameState(tournamentId: string, userId: string) {
    const tournament = await this.prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        tournamentQuestions: {
          orderBy: { orderIndex: 'asc' },
          include: { question: { include: { localizations: true, questionImages: { orderBy: { orderIndex: 'asc' } }, answerImages: { orderBy: { orderIndex: 'asc' } } } } },
        },
        participants: { include: { user: { include: { profile: { select: { nickname: true } } } } } },
      },
    });
    if (!tournament) return { status: 'NOT_FOUND' };

    // Find last used question
    const lastUsed = tournament.tournamentQuestions.filter(tq => tq.isUsed).pop();
    
    // Find my participant
    const myParticipant = tournament.participants.find(p => p.userId === userId);
    
    // Find my answer for current question
    let myAnswer = null;
    if (lastUsed) {
      myAnswer = await this.prisma.answer.findFirst({
        where: { tournamentId, questionId: lastUsed.questionId, userId },
        include: { judgement: true },
      });
    }

    // Get realtime phase from gateway
    const gameState = this.realtime.getGameState(tournamentId);
    const { phase, timerSeconds } = derivePhase(Date.now(), gameState);

    // Role comes from the database, not from the token: a demoted account must
    // not keep seeing answers until its access token expires.
    const currentUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const userAlreadyJudged = !!(myAnswer && myAnswer.judgement);
    const canSeeCorrectAnswer = mayRevealCorrectAnswer({
      role: currentUser?.role,
      phase,
      tournamentStatus: tournament.status,
      viewerAnswerJudged: userAlreadyJudged,
    });

    // Every player's answer to the current question.
    //
    // The comment here used to say "(admin)" while the route behind it was
    // @UseGuards(JwtAuthGuard) — any signed-in account at all. So during the
    // answering window a second account could read what the fastest player had
    // just typed and submit it as its own. Nothing about that needed skill:
    // one GET, no admin anything.
    //
    // Other people's answers now travel only once the reveal has happened,
    // and only those already ruled on — the same rule the public live feed
    // uses. A player's own answer is returned separately, in `myAnswer`.
    let allAnswers: any[] = [];
    if (lastUsed && canSeeCorrectAnswer) {
      const rows = await this.prisma.answer.findMany({
        where: { tournamentId, questionId: lastUsed.questionId },
        include: { user: { include: { profile: { select: { nickname: true } } } }, judgement: true },
        orderBy: { submittedAt: 'asc' },
      });
      allAnswers = rows.filter((a) => a.userId === userId || a.judgement);
    }

    return {
      status: tournament.status,
      currentQuestion: lastUsed ? {
        questionId: lastUsed.questionId,
        orderIndex: lastUsed.orderIndex,
        localizations: lastUsed.question.localizations.map(l => ({
          language: l.language,
          questionText: l.questionText,
          correctAnswer: canSeeCorrectAnswer ? l.correctAnswerLocalized : undefined,
        })),
        questionImages: (lastUsed.question as any).questionImages || [],
        answerImages: canSeeCorrectAnswer ? ((lastUsed.question as any).answerImages || []) : [],
      } : null,
      phase,
      timerSeconds,
      myParticipant: myParticipant ? {
        matchStatus: myParticipant.matchStatus,
        scoreUser: myParticipant.currentScoreUser,
        scoreSystem: myParticipant.currentScoreSystem,
      } : null,
      myAnswer: myAnswer ? {
        answerText: myAnswer.answerText,
        judgement: myAnswer.judgement ? {
          decision: myAnswer.judgement.decision,
        } : null,
      } : null,
      allAnswers: allAnswers.map(a => ({
        id: a.id,
        answerText: a.answerText,
        user: { profile: { nickname: a.user?.profile?.nickname } },
        judgement: a.judgement ? { decision: a.judgement.decision } : null,
      })),
      questionsUsed: tournament.tournamentQuestions.filter(tq => tq.isUsed).length,
      questionsTotal: tournament.tournamentQuestions.length,
    };
  }
}
