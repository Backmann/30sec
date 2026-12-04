import { RealtimeService } from './realtime.service';

/**
 * «Закрыть вопрос сейчас» — и чего эта кнопка не должна делать.
 *
 * Зачем она: четвёртая репетиция на боевом (04.12.2026) измерила 297 секунд
 * ожидания часов из 777 — 38% матча ведущий смотрел на таймер, доигрывающий
 * за одного молчащего человека. Досрочное раскрытие тут не спасает: у
 * неответившего нет строки ответа, значит нет суждения, значит число суждений
 * никогда не догонит число игроков. На тринадцатом вопросе молчащий выбыл, и
 * все последующие десять закрылись по 20.7 с вместо 50.5.
 *
 * Чего она не должна делать — и ровно это здесь проверяется:
 *
 *   - не работать вне фазы ответов. В чтении у ведущего есть «продлить», а
 *     закрытие в чтении означает вопрос, на который никто не успел ответить;
 *   - не закрывать дважды. Кнопку нажмут ещё раз, не поверив, что сработало;
 *   - не заводить второго правила игры: молчавший обязан получить то же, что
 *     и при истёкших часах, тем же путём, что и при истёкших часах.
 *
 * Фаза спрашивается у derivePhase, а не сверяется руками. Поэтому здесь нет
 * ни одного случая, где состояние подогнано под внутреннее сравнение времени:
 * все случаи заданы сроками, как их видит остальная игра.
 */
describe('ведущий закрывает вопрос, не дожидаясь часов', () => {
  const QID = 'q-1';
  const TID = 't-1';

  // autoRejectMissing ловит всё и печатает в console.error. Зелёный тест
  // поверх брошенного исключения — то же самое, что молча не
  // откомпилированный тест: он однажды уже выключил целый путь кода. Поэтому
  // любая проглоченная ошибка здесь валит набор.
  let swallowed: unknown[][];
  let realError: typeof console.error;
  beforeEach(() => {
    swallowed = [];
    realError = console.error;
    console.error = (...args: unknown[]) => { swallowed.push(args); };
  });
  afterEach(() => {
    console.error = realError;
    expect(swallowed).toEqual([]);
  });

  function harness(state: any | null, opts: { missing?: string[]; answered?: string[] } = {}) {
    const events: string[] = [];
    let stored = state;

    const gateway = {
      getGameState: () => stored,
      setGameState: (_id: string, s: any) => {
        stored = s;
      },
      setGamePhase: (_id: string, phase: string) => {
        if (stored) stored = { ...stored, phase };
        events.push(`phase:${phase}`);
      },
      emitPhaseChanged: (_id: string, phase: string, sec: number) =>
        events.push(`phase_changed:${phase}:${sec}`),
      emitQuestionLocked: () => events.push('locked'),
      emitTimerTick: () => events.push('tick'),
      emitAnswerSubmitted: () => events.push('answer_submitted'),
      emitJudgementReady: () => events.push('judgement_ready'),
      emitJudgementsRevealed: () => events.push('revealed'),
      emitMatchFinished: () => events.push('match_finished'),
    } as any;

    const participants = [...(opts.missing ?? []), ...(opts.answered ?? [])].map((userId) => ({
      id: `p-${userId}`,
      userId,
      currentScoreUser: 0,
      currentScoreSystem: 0,
      matchStatus: 'PLAYING',
      user: { profile: { nickname: userId } },
    }));

    const scored: Array<{ userId: string; scoreSystem: number; matchStatus: string }> = [];
    const prisma = {
      tournamentParticipant: {
        count: async () => participants.length,
        findMany: async () => participants,
        update: async ({ where, data }: any) => {
          const p = participants.find((x) => x.id === where.id)!;
          scored.push({
            userId: p.userId,
            scoreSystem: data.currentScoreSystem,
            matchStatus: data.matchStatus,
          });
          return p;
        },
      },
      answer: {
        findMany: async () => (opts.answered ?? []).map((userId) => ({ userId })),
        create: async ({ data }: any) => ({ id: `a-${data.userId}`, ...data }),
      },
      questionLocalization: { findFirst: async () => ({ correctAnswerLocalized: 'Юпитер' }) },
      tournament: { findUnique: async () => ({ createdBy: 'host-1' }) },
      judgement: {
        create: async ({ data }: any) => {
          events.push(`judged:${data.decision}:${data.reasonCode}`);
          return { id: 'j-1', ...data };
        },
      },
      playerStat: { updateMany: async () => ({ count: 1 }) },
    } as any;

    const liveView = { pushSoon: () => {}, forget: () => {}, markRevealed: () => {} } as any;
    const stateStore = { save: () => {}, remove: () => {} } as any;

    const service = new RealtimeService(gateway, prisma, stateStore, liveView);
    return { service, events, scored, read: () => stored };
  }

  /** Сроки, как их видит остальная игра: 20 с чтение, затем 30 с ответы. */
  const answering = (msIntoAnswering = 5_000) => {
    const now = Date.now();
    return {
      questionId: QID,
      readingEndsAt: now - msIntoAnswering,
      answeringEndsAt: now - msIntoAnswering + 30_000,
    };
  };

  it('отказывает, когда никакого вопроса не идёт', () => {
    const { service } = harness(null);
    expect(service.closeAnsweringNow(TID)).toBe(false);
  });

  it('отказывает в фазе чтения', () => {
    // Там у ведущего «продлить чтение». Закрытие здесь — промах рукой.
    const now = Date.now();
    const { service, events } = harness({
      questionId: QID,
      readingEndsAt: now + 12_000,
      answeringEndsAt: now + 42_000,
    });

    expect(service.closeAnsweringNow(TID)).toBe(false);
    expect(events).toEqual([]);
  });

  it('отказывает, когда часы уже вышли сами', () => {
    const now = Date.now();
    const { service } = harness({
      questionId: QID,
      readingEndsAt: now - 50_000,
      answeringEndsAt: now - 30_000,
    });

    expect(service.closeAnsweringNow(TID)).toBe(false);
  });

  it('отказывает, когда вопрос уже закрыт досрочным раскрытием', () => {
    // Часы ещё идут, но все ответили и все судимы: состояние уже 'locked'.
    // derivePhase про это знает — и именно поэтому фазу спрашивают у него.
    const { service } = harness({ ...answering(), phase: 'locked' });

    expect(service.closeAnsweringNow(TID)).toBe(false);
  });

  it('закрывает в фазе ответов и говорит экранам сразу', () => {
    const { service, events, read } = harness(answering());
    const before = Date.now();

    expect(service.closeAnsweringNow(TID)).toBe(true);

    // Срок ответов перенесён на «сейчас», а не стёрт: по нему считают и
    // экраны, и перезаведённые часы.
    expect(read().answeringEndsAt).toBeGreaterThanOrEqual(before);
    expect(read().answeringEndsAt).toBeLessThanOrEqual(Date.now());
    // Экраны узнают до того, как придёт очередной толчок, иначе они
    // продолжают отсчитывать окно, которого уже нет.
    expect(events).toContain('phase_changed:answering:0');
    // И вопрос закрыт существующим путём, а не новым.
    expect(events).toContain('locked');
    expect(read().phase).toBe('locked');
  });

  it('второе нажатие ничего не делает', () => {
    const { service, events } = harness(answering());

    expect(service.closeAnsweringNow(TID)).toBe(true);
    const after = [...events];
    expect(service.closeAnsweringNow(TID)).toBe(false);
    expect(events).toEqual(after);
  });

  it('молчавший получает то же, что при истёкших часах', async () => {
    const { service, events, scored } = harness(answering(), {
      missing: ['тихий'],
      answered: ['ответил'],
    });

    expect(service.closeAnsweringNow(TID)).toBe(true);
    // autoRejectMissing асинхронна и вызывается без await изнутри: ждём
    // микрозадачи, а не угадываем задержку.
    await new Promise((r) => setTimeout(r, 0));

    expect(events).toContain('judged:REJECTED:NO_ANSWER');
    expect(scored).toEqual([
      { userId: 'тихий', scoreSystem: 1, matchStatus: 'PLAYING' },
    ]);
  });

  it('не трогает того, кто ответил', async () => {
    const { service, scored } = harness(answering(), { answered: ['ответил'] });

    expect(service.closeAnsweringNow(TID)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(scored).toEqual([]);
  });
});
