/**
 * Plays a whole 23-question match against the live server, then removes every
 * trace of itself.
 *
 * Why this exists: the full match has only ever been played in CI, against a
 * throwaway database, with timings shortened to make a test bearable. On the
 * real server the first complete run of twenty-three questions would have
 * happened in front of an audience. Anything that only shows up at length —
 * a timer that drifts, memory that grows, a question that will not launch,
 * a score that stops agreeing with the rulings — would have shown up then.
 *
 * It runs INSIDE the API container, because the application's own Prisma
 * client, its database URL and its JWT secret are all there, and because the
 * API answers on 127.0.0.1:3000 from inside. Nothing is printed that is not
 * safe to paste into a chat: no secrets, no tokens.
 *
 * Everything it touches is marked and deleted afterwards, in try/finally, so
 * a crash halfway through still cleans up:
 *   - users with e-mails at @rehearsal.invalid
 *   - one tournament whose title starts with REHEARSAL_PREFIX
 *   - the questions that tournament was filled with (theme 'TEST')
 *
 * Install and run on the server:
 *
 *   docker cp scripts/rehearsal.mjs 30sec-api:/app/rehearsal.mjs
 *   docker compose exec -T api node /app/rehearsal.mjs --yes
 *
 * Copied to /app rather than /tmp on purpose: Node resolves @prisma/client by
 * walking up from the script, and from /tmp it never reaches /app/node_modules.
 * The browser seeder learned this the hard way.
 *
 * Flags:
 *   --yes        actually play. Without it the script only rehearses its own
 *                setup and teardown and plays nothing.
 *   --players=N  how many bots (default 8)
 *   --questions=N  how many questions to play (default 23, the real pool)
 */

import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { QUESTIONS as BANK } from './rehearsal-questions.mjs';

const API = process.env.REHEARSAL_API ?? 'http://127.0.0.1:3000/api';
const REHEARSAL_PREFIX = 'РЕПЕТИЦИЯ — не турнир';
const EMAIL_DOMAIN = 'rehearsal.invalid';

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const FLAG_YES = process.argv.includes('--yes');
const PLAYERS = Number(arg('players', 8));
const QUESTIONS = Number(arg('questions', 23));

/** Турнир идёт до этого счёта, а не до конца пула вопросов. */
const MAX_SCORE = 12;

/**
 * Кто из игроков насколько силён — и почему это не произвол.
 *
 * Раньше верность задавалась одной строкой `(i + n) % 3 === 0`: каждый
 * отвечал верно примерно в трети случаев. Арифметика правил говорит, чем это
 * кончается, и ответ стоил всей проверки: все восемь набирают 12 очков системе
 * раньше, чем 12 себе, то есть исход всегда `LOST 8, WON 0`. Выигрышный путь
 * приложения — статус WON, `finishedAt` победителя, достижение за счёт 12:11,
 * завершение по достижению порога — не проверялся **ни одним** прогоном, и я
 * трижды называл такой прогон серьёзной проверкой.
 *
 * Повадки подобраны так, чтобы матч прошёл оба пути и оба их края:
 *
 *   игрок 1 — верно в трёх случаях из четырёх: WON примерно на 15-м вопросе;
 *   игрок 2 — верно в двух из трёх: WON примерно на 17-м;
 *   игрок 3 — через вопрос, начиная с верного: WON на последнем, 12:11 —
 *             ровно тот счёт, на котором держится достижение
 *             `wonOnFinalQuestion` (game-rules.ts), и единственный, которым
 *             его можно получить;
 *   игрок 4 — через вопрос, начиная с неверного: LOST на последнем, 11:12 —
 *             зеркало предыдущего;
 *   остальные — прежняя треть: LOST к 17–18-му вопросу;
 *   последний — он же молчун, LOST раньше всех.
 *
 * Проверено расчётом до правки, а не после: 3 WON, 5 LOST, все 23 вопроса
 * сыграны, порог не превышен ни у кого.
 */
function rightAt(i, n, players) {
  if (i === players - 1) return (i + n) % 3 === 0;
  if (i === 0) return n % 4 !== 0;
  if (i === 1) return n % 3 !== 0;
  if (i === 2) return n % 2 === 1;
  if (i === 3) return n % 2 === 0;
  return (i + n) % 3 === 0;
}

/**
 * Чем обязан кончиться матч — посчитано из правил до того, как он начался.
 *
 * Это и есть независимая правда, которой до сих пор не было: сверять счёт с
 * числом принятых ответов — значит сверять приложение с самим собой, ведь
 * принимало их оно. Здесь порог, выбывание и начисление посчитаны отдельной
 * реализацией по `apps/api/src/common/game-rules.ts` (строки 73–119), и
 * расхождение значит одно из двух: либо эта модель неверна, либо приложение
 * нарушает своё правило. Оба случая стоят того, чтобы о них узнать.
 */
function predictMatch(players, questions) {
  const derive = (u, s) =>
    u >= MAX_SCORE
      ? 'WON'
      : s >= MAX_SCORE
        ? 'LOST'
        : u + s >= questions
          ? u > s
            ? 'WON'
            : u < s
              ? 'LOST'
              : 'FINISHED'
          : 'PLAYING';

  const seats = Array.from({ length: players }, () => ({ u: 0, s: 0, st: 'PLAYING', endedAt: null }));
  let emptiedAt = null;
  for (let n = 1; n <= questions; n++) {
    if (seats.every((x) => x.st !== 'PLAYING')) {
      emptiedAt = n;
      break;
    }
    for (const [i, seat] of seats.entries()) {
      if (seat.st !== 'PLAYING') continue;
      const silent = n % 4 !== 0 && i === players - 1;
      if (silent) seat.s += 1;
      else if (rightAt(i, n, players)) seat.u += 1;
      else seat.s += 1;
      const d = derive(seat.u, seat.s);
      if (d !== 'PLAYING') {
        seat.st = d;
        seat.endedAt = n;
      }
    }
  }
  return { seats, emptiedAt, playedQuestions: emptiedAt ? emptiedAt - 1 : questions };
}

/**
 * Does this answer mean the right one?
 *
 * The host's judgement, written down: case, ё, outer spaces and a leading
 * "в " set aside, because no host rejects "в Париже" for a question about
 * where a tower stands. Deliberately NOT the application's own matcher — a
 * rehearsal that asks the application whether the application was right is
 * a circle, and a circle always agrees with itself.
 */
function meansTheSame(text, item) {
  const flat = (v) =>
    String(v ?? '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .replace(/^в /, '')
      .trim();
  const typed = flat(text);
  return [item.a, ...item.same].some((good) => flat(good) === typed);
}

/** Сколько решений досталось человеку и сколько приложение взяло на себя. */
let handWork = 0;
let autoWork = 0;
/** Сколько раз каждый игрок ответил верно — по банку, а не по мнению приложения. */
const rightAnswers = new Map();

const prisma = new PrismaClient();
const started = Date.now();
const since = () => `${((Date.now() - started) / 1000).toFixed(1)}с`;
const say = (...parts) => console.log(`[${since()}]`, ...parts);

/** Problems worth a person's attention. Collected, not thrown: the match
 *  should finish so the report covers all of it. */
const findings = [];
const note = (what) => {
  findings.push(what);
  say('⚠️ ', what);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return parsed;
}

function tokenFor(user, secret) {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role }, secret, {
    expiresIn: '2h',
  });
}

async function makeUser(nickname, role, secret) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await prisma.user.create({
    data: {
      email: `${nickname}-${stamp}@${EMAIL_DOMAIN}`,
      passwordHash: 'not-a-usable-hash',
      role,
      emailVerifiedAt: new Date(),
      profile: { create: { nickname, language: 'ru' } },
      playerStats: { create: {} },
    },
  });
  return { ...user, nickname, token: tokenFor(user, secret) };
}

/**
 * Refuses to start when a real match might be running.
 *
 * A rehearsal that interrupts a tournament is worse than no rehearsal, and
 * "nobody is playing right now" is not something to assume at 14:00 on a
 * Tuesday.
 */
async function refuseIfBusy() {
  const live = await prisma.tournament.findMany({
    where: { status: 'LIVE' },
    select: { id: true, title: true },
  });
  const real = live.filter((t) => !t.title.startsWith(REHEARSAL_PREFIX));
  if (real.length) {
    throw new Error(
      `идёт настоящий турнир (${real.map((t) => t.title).join(', ')}) — репетиция отменена`,
    );
  }
}

/** Removes everything this script could have created, in an order the
 *  foreign keys accept, and reports what was left behind. */
async function cleanUp() {
  say('убираю за собой');

  const tournaments = await prisma.tournament.findMany({
    where: { title: { startsWith: REHEARSAL_PREFIX } },
    select: { id: true },
  });
  const ids = tournaments.map((t) => t.id);

  for (const tournamentId of ids) {
    // Judgements hang off answers and go with them; answers must go before
    // the participants and the questions they point at.
    const answers = await prisma.answer.findMany({
      where: { tournamentId },
      select: { id: true },
    });
    if (answers.length) {
      await prisma.judgement.deleteMany({
        where: { answerId: { in: answers.map((a) => a.id) } },
      });
      await prisma.answer.deleteMany({ where: { tournamentId } });
    }
    const tqs = await prisma.tournamentQuestion.findMany({
      where: { tournamentId },
      select: { questionId: true },
    });
    await prisma.tournamentParticipant.deleteMany({ where: { tournamentId } });
    await prisma.tournamentQuestion.deleteMany({ where: { tournamentId } });
    await prisma.tournament.delete({ where: { id: tournamentId } });

    // Only the scaffolding questions, and only the ones this tournament was
    // filled with: 'TEST' marks them, and four of them once ended up in the
    // real bank with no way to tell them apart.
    //
    // Counted out loud. The first version did this silently, and when it
    // removed one question out of twenty-three nobody could tell whether the
    // loop had run, whether the condition was wrong, or whether the delete
    // had been refused — so the next run said nothing useful either.
    let removed = 0;
    const refused = [];
    for (const { questionId } of tqs) {
      const q = await prisma.question.findUnique({
        where: { id: questionId },
        select: { theme: true, tournaments: { select: { id: true } } },
      });
      if (!q) continue;
      if (q.theme !== 'TEST') {
        refused.push(`${questionId.slice(0, 8)}: тема «${q.theme}», не служебный`);
        continue;
      }
      if (q.tournaments.length) {
        refused.push(`${questionId.slice(0, 8)}: ещё в ${q.tournaments.length} турнире(ах)`);
        continue;
      }
      try {
        await prisma.questionLocalization.deleteMany({ where: { questionId } });
        await prisma.question.delete({ where: { id: questionId } });
        removed++;
      } catch (e) {
        refused.push(`${questionId.slice(0, 8)}: ${e.message.split('\n').pop().slice(0, 100)}`);
      }
    }
    say(`служебных вопросов удалено ${removed} из ${tqs.length}`);
    if (refused.length) {
      note(`не удалось удалить ${refused.length} служебных вопросов`);
      refused.slice(0, 5).forEach((r) => say(`   ${r}`));
    }
  }

  // Второй проход по вопросам — по создателю, а не по связи с турниром.
  //
  // Первого прохода не хватает с 01.12.2026, и ровно из-за новой правки:
  // завершение турнира возвращает неиспользованные вопросы в библиотеку, то
  // есть удаляет их строки в tournament_questions. Когда турнир закончился
  // сам на девятнадцатом вопросе, пять незаданных вопросов потеряли связь с
  // ним раньше, чем уборка о них узнала, — и остались в банке, а вместе с
  // ними остался неудаляемым бот-ведущий, на котором они висят.
  //
  // Поиск по создателю этого не боится: кто создал, тот и уберёт.
  const strays = await prisma.question.findMany({
    where: {
      theme: 'TEST',
      tournaments: { none: {} },
      creator: { email: { endsWith: `@${EMAIL_DOMAIN}` } },
    },
    select: { id: true },
  });
  for (const { id } of strays) {
    try {
      await prisma.questionLocalization.deleteMany({ where: { questionId: id } });
      await prisma.question.delete({ where: { id } });
    } catch (e) {
      note(`осиротевший вопрос ${id.slice(0, 8)} не удаляется: ${e.message.split('\n').pop().slice(0, 100)}`);
    }
  }
  if (strays.length) say(`осиротевших служебных вопросов убрано: ${strays.length}`);

  const bots = await prisma.user.findMany({
    where: { email: { endsWith: `@${EMAIL_DOMAIN}` } },
    select: { id: true },
  });
  for (const { id } of bots) {
    await prisma.playerStat.deleteMany({ where: { userId: id } });
    await prisma.profile.deleteMany({ where: { userId: id } });
    await prisma.user.delete({ where: { id } }).catch((e) => {
      note(`не удалось удалить бота ${id}: ${e.message.slice(0, 120)}`);
    });
  }

  // Say plainly whether the place is clean, rather than assuming it.
  const leftTournaments = await prisma.tournament.count({
    where: { title: { startsWith: REHEARSAL_PREFIX } },
  });
  const leftUsers = await prisma.user.count({
    where: { email: { endsWith: `@${EMAIL_DOMAIN}` } },
  });
  // Только то, что создала репетиция. Прежняя версия считала и чужой мусор:
  // на боевом уже лежало 14 бесхозных служебных вопросов от прошлых проверок,
  // и пробный ход объявил их своей недоработкой.
  const leftQuestions = await prisma.question.count({
    where: {
      theme: 'TEST',
      tournaments: { none: {} },
      creator: { email: { endsWith: `@${EMAIL_DOMAIN}` } },
    },
  });
  say(
    `после уборки осталось: турниров ${leftTournaments}, ботов ${leftUsers}, ` +
      `бесхозных тестовых вопросов ${leftQuestions}`,
  );
  if (leftTournaments || leftUsers || leftQuestions) {
    note('уборка неполная — посмотрите числа выше');
  }
}

async function playMatch(host, bots) {
  const created = await call('/tournaments', {
    method: 'POST',
    token: host.token,
    body: {
      title: `${REHEARSAL_PREFIX} ${new Date().toISOString().slice(11, 16)}`,
      type: 'WEEKLY',
      startAt: new Date().toISOString(),
    },
  });
  const id = created.id;
  say(`турнир создан: ${id}`);

  // Говорим, чем матч обязан кончиться, ДО того как он начался. Предсказание,
  // объявленное после результата, подстраивается под него само.
  const forecast = predictMatch(bots.length, QUESTIONS);
  const tally = (st) => forecast.seats.filter((x) => x.st === st).length;
  say(
    `предсказание по правилам: вопросов ${forecast.playedQuestions}, ` +
      `победят ${tally('WON')}, проиграют ${tally('LOST')}, ничья ${tally('FINISHED')}`,
  );

  // Свои вопросы вместо заглушек «Вопрос номер 7». Тема TEST оставлена: по
  // ней уборка их и находит. Создаём напрямую, потому что проверяем игру, а
  // не заполнялку.
  const byQuestionId = new Map();
  const pool = BANK.slice(0, QUESTIONS);
  for (const [i, item] of pool.entries()) {
    const q = await prisma.question.create({
      data: {
        category: 'LOGIC',
        theme: 'TEST',
        status: 'DRAFT',
        createdBy: host.id,
        localizations: {
          create: [{ language: 'ru', questionText: item.q, correctAnswerLocalized: item.a }],
        },
      },
    });
    await prisma.tournamentQuestion.create({
      data: { tournamentId: id, questionId: q.id, orderIndex: i, isUsed: false },
    });
    byQuestionId.set(q.id, item);
  }
  say(`вопросов в турнире: ${byQuestionId.size}, из своего банка`);
  if (byQuestionId.size < QUESTIONS) {
    note(`в банке только ${BANK.length} вопросов, а нужно ${QUESTIONS}`);
  }

  for (const bot of bots) {
    await prisma.tournamentParticipant.create({
      data: { userId: bot.id, tournamentId: id, matchStatus: 'APPROVED' },
    });
  }

  await call(`/tournaments/${id}/start`, { method: 'POST', token: host.token });
  say(`турнир запущен, игроков ${bots.length}`);

  const perQuestion = [];
  let finishedItself = false;

  for (let n = 1; n <= QUESTIONS; n++) {
    const qStart = Date.now();
    try {
      await call(`/tournaments/${id}/launch-question`, { method: 'POST', token: host.token });
    } catch (e) {
      // Турнир мог закончиться сам: кто-то набрал 12 очков. Это норма, а не
      // поломка, и путать одно с другим — значит гнаться за призраком.
      const t = await prisma.tournament.findUnique({
        where: { id },
        select: { status: true },
      });
      if (t?.status === 'FINISHED') {
        // Почему именно — не выдумываем: либо кто-то набрал 12, либо играть
        // стало некому. Запрос скажет точно.
        const left = await prisma.tournamentParticipant.count({
          where: { tournamentId: id, matchStatus: { in: ['PLAYING', 'APPROVED'] } },
        });
        const winner = await prisma.tournamentParticipant.count({
          where: { tournamentId: id, matchStatus: 'WON' },
        });
        say(
          `турнир закончился сам на вопросе ${n}: ` +
            `играющих не осталось (${left}), победителей ${winner}`,
        );
        finishedItself = true;
        break;
      }
      note(`вопрос ${n}: запуск отказан — ${e.message.slice(0, 160)}`);
      break;
    }

    // Wait out the reading phase by asking the server, not by guessing its
    // length: READING_MS lives in the server's own environment.
    let state = await call(`/tournaments/${id}/live-state`, { token: host.token });
    const launched = Date.now();
    while (state.phase === 'reading') {
      await sleep(1000);
      state = await call(`/tournaments/${id}/live-state`, { token: host.token });
    }
    const readingTook = Date.now() - launched;

    // Эталон больше не читается из живого состояния: он есть в банке, а банк
    // и есть независимая правда, с которой мы сверяем приложение.
    const questionId = state.currentQuestion?.questionId;
    if (!questionId) {
      note(`вопрос ${n}: живое состояние не называет вопрос — играть нечем`);
      break;
    }

    // Отвечают только те, кто ещё играет. Турнир идёт до 12 очков, а не до
    // конца пула, поэтому игроки выбывают по ходу, и ответ от выбывшего —
    // не находка, а непонимание правил.
    const stillPlaying = new Set(
      (state.participants ?? [])
        .filter((p) => p.matchStatus === 'PLAYING' || p.matchStatus === 'APPROVED')
        .map((p) => p.userId),
    );
    if (stillPlaying.size === 0) {
      note(`вопрос ${n}: играть не с кем — все участники закончили, а турнир всё ещё идёт`);
      break;
    }

    // Что игроки печатают на самом деле.
    //
    // Треть отвечает верно, но не всегда теми же буквами: «юпитер», «ЮПИТЕР»,
    // «Фёдор Достоевский» вместо «Достоевский», «двенадцать» вместо «12».
    // Часть из этого приложение примет само, часть не примет — и ровно это
    // мы и хотим измерить, а не задать заранее.
    //
    // Остальные ошибаются правдоподобно и ПОВТОРЯЮТСЯ: двое пишут «Сидней»,
    // и это одна группа и одно решение. Прежние «неверно-7-3» были уникальны
    // у каждого, поэтому группировке было нечего группировать.
    const item = byQuestionId.get(questionId);
    if (!item) {
      note(`вопрос ${n}: не нахожу его в своём банке — играть нечем`);
      break;
    }
    let answered = 0;
    for (const [i, bot] of bots.entries()) {
      // Молчит не всегда один и тот же: если молчащий есть в каждом вопросе,
      // досрочное закрытие не сработает ни разу и останется непроверенным.
      // Каждый четвёртый вопрос играется полным составом.
      if (n % 4 !== 0 && i === bots.length - 1) continue;
      if (!stillPlaying.has(bot.id)) continue;

      const right = rightAt(i, n, bots.length);
      const text = right
        ? [item.a, ...item.same][(i + n) % (item.same.length + 1)]
        : item.wrong[(i + n) % item.wrong.length];
      try {
        await call('/answers/submit', {
          method: 'POST',
          token: bot.token,
          body: { tournamentId: id, questionId, answerText: String(text).slice(0, 50) },
        });
        answered++;
        if (right) rightAnswers.set(bot.id, (rightAnswers.get(bot.id) ?? 0) + 1);
      } catch (e) {
        note(`вопрос ${n}: ответ игрока ${bot.nickname} не принят — ${e.message.slice(0, 140)}`);
      }
    }

    // Судим так, как судил бы человек: по смыслу, а не по совпадению строк.
    //
    // Раньше решение бралось из `matchesReference`, то есть из мнения самого
    // приложения, — и проверка получалась круговой: приложение само себе
    // ставило оценку. Теперь решает банк: «Фёдор Достоевский» верно, даже
    // если приложение этого не знает, а «Сидней» неверно, даже если похоже.
    let decisions = 0;
    let autoAccepted = 0;
    for (let guard = 0; guard < 20; guard++) {
      state = await call(`/tournaments/${id}/live-state`, { token: host.token });
      const groups = state.answerGroups ?? [];
      autoAccepted = groups.filter((g) => g.autoAccepted).length;
      const pending = groups.filter((g) => !g.isEmpty && g.pendingAnswerIds?.length);
      if (!pending.length) break;
      const group = pending[0];
      const verdict = meansTheSame(group.answerText, item) ? 'ACCEPTED' : 'REJECTED';
      await call('/judgements/group', {
        method: 'POST',
        token: host.token,
        body: { answerIds: group.pendingAnswerIds, decision: verdict },
      });
      decisions++;
    }
    handWork += decisions;
    autoWork += autoAccepted;

    // Waiting for the question to end, and remembering HOW it ended.
    //
    // There are two honest endings. If every active player answered and every
    // answer was judged, the question shuts itself at once. If anybody stayed
    // silent it cannot: they may still be typing, and the clock is the only
    // thing that can decide they are not. The first version of this script
    // called the second case a fault, which is the script misreading the
    // rules rather than the application breaking them — and then it launched
    // the next question over the open one and was rightly refused.
    // Пустая правда — не правда. При нуле игроков «все ответили» истинно и
    // бессмысленно: именно так первый прогон выдал пять находок подряд на
    // вопросах, которые некому было играть.
    const everybodyAnswered = stillPlaying.size > 0 && answered === stillPlaying.size;
    const judgedAt = Date.now();
    let closedAt = null;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      state = await call(`/tournaments/${id}/live-state`, { token: host.token });
      if (state.phase !== 'reading' && state.phase !== 'answering') {
        closedAt = Date.now();
        break;
      }
      await sleep(1000);
    }
    if (!closedAt) {
      note(`вопрос ${n}: не закрылся за 90 с после решений — дальше играть нечем`);
      perQuestion.push({ n, readingMs: readingTook, totalMs: Date.now() - qStart, answered, decisions, closedEarly: false, everybodyAnswered });
      break;
    }

    // "Closed early" means it did not wait for the clock. Only worth a
    // finding when everybody HAD answered and been judged: then the question
    // had no reason left to stay open.
    const waitedAfterJudging = closedAt - judgedAt;
    const closedEarly = waitedAfterJudging < 2000;
    if (everybodyAnswered && !closedEarly) {
      note(
        `вопрос ${n}: все ответили и все судимы, но вопрос висел ещё ` +
          `${(waitedAfterJudging / 1000).toFixed(1)} с вместо того, чтобы закрыться`,
      );
    }

    perQuestion.push({
      n,
      readingMs: readingTook,
      totalMs: Date.now() - qStart,
      waitedAfterJudging,
      answered,
      decisions,
      closedEarly,
      everybodyAnswered,
    });
    say(
      `вопрос ${n}/${QUESTIONS}: ответов ${answered}/${stillPlaying.size}, решений ${decisions}, ` +
        `${((Date.now() - qStart) / 1000).toFixed(1)}с, ` +
        (closedEarly
          ? 'закрылся сразу'
          : `ждал часы ещё ${(waitedAfterJudging / 1000).toFixed(1)}с`),
    );
  }

  // Самозавершение видно только по отказу в запуске следующего вопроса — а на
  // матче, доигравшем весь пул, двадцать четвёртый вопрос никто не просит.
  // Поэтому в четвёртом прогоне (04.12.2026) в отчёте стояло «турнир завершён
  // ведущим», и это была просто моя собственная строка о своём же вызове, а не
  // свидетельство о том, что было до него. На полном пуле самозавершение было
  // непроверяемо в принципе.
  //
  // Теперь спрашиваем состояние, а не выводим его из того, чего не случилось.
  if (!finishedItself) {
    const before = await prisma.tournament.findUnique({
      where: { id },
      select: { status: true },
    });

    if (before?.status === 'FINISHED') {
      finishedItself = true;
      say('турнир завершился сам — к завершению ведущим было уже нечего завершать');
    } else {
      // И вот настоящий инвариант, которого до сих пор не было ни одного:
      // если играть уже некому, турнир обязан был завершиться сам — за это
      // отвечает finishIfNobodyLeft, вызываемый после каждого суждения. Если
      // он остался LIVE, ведущий, закрывший ноутбук, оставил бы его висеть на
      // сайте. Ровно эту беду нашёл первый полный прогон 01.12.2026, и до
      // сейчас прогон не умел проверить, что она закрыта.
      const left = await prisma.tournamentParticipant.count({
        where: { tournamentId: id, matchStatus: { in: ['PLAYING', 'APPROVED'] } },
      });
      if (left === 0) {
        note(
          `турнир остался ${before?.status ?? 'неизвестно'}, хотя играть уже некому — ` +
            `самозавершение не сработало`,
        );
      }
      await call(`/tournaments/${id}/finish`, { method: 'POST', token: host.token });
      say(
        `турнир завершён ведущим (был ${before?.status ?? 'неизвестно'}, ` +
          `игроков в игре ${left})`,
      );
    }
  }

  await checkInvariants(id, perQuestion, finishedItself, bots);
  return { id, perQuestion, finishedItself };
}

/**
 * The questions worth asking of a finished match, asked of the database
 * rather than of the screen.
 */
async function checkInvariants(tournamentId, perQuestion, finishedItself, bots) {
  const t = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: { status: true, endAt: true },
  });
  if (t?.status !== 'FINISHED') note(`турнир закончился со статусом ${t?.status}`);

  const answers = await prisma.answer.findMany({
    where: { tournamentId },
    select: { id: true, userId: true },
  });
  const judgements = await prisma.judgement.findMany({
    where: { answer: { tournamentId } },
    select: { answerId: true, decision: true },
  });

  const judgedOnce = new Map();
  for (const j of judgements) judgedOnce.set(j.answerId, (judgedOnce.get(j.answerId) ?? 0) + 1);
  const twice = [...judgedOnce.entries()].filter(([, count]) => count > 1);
  if (twice.length) note(`${twice.length} ответов получили больше одного решения`);

  const unjudged = answers.filter((a) => !judgedOnce.has(a.id));
  if (unjudged.length) note(`${unjudged.length} ответов остались без решения`);

  // Сколько вопросов сыграно — не инвариант: матч идёт до 12 очков, и
  // закончиться на тринадцатом вопросе для него нормально. Находка только
  // одна: матч оборвался, никого не доведя до конца.
  const unfinished = await prisma.tournamentParticipant.count({
    where: { tournamentId, matchStatus: { in: ['PLAYING', 'APPROVED'] } },
  });
  if (!finishedItself && unfinished === 0 && perQuestion.length < QUESTIONS) {
    note(`матч оборвался на ${perQuestion.length} вопросе, никто не доиграл`);
  }

  const shouldHaveClosed = perQuestion.filter((q) => q.everybodyAnswered && !q.closedEarly);
  if (shouldHaveClosed.length) {
    note(
      `${shouldHaveClosed.length} вопросов не закрылись, хотя все ответили и все судимы: ` +
        shouldHaveClosed.map((q) => q.n).join(', '),
    );
  }

  // The number the whole match rests on: a player's score is the count of
  // their accepted answers.
  const accepted = new Map();
  const byAnswer = new Map(answers.map((a) => [a.id, a.userId]));
  for (const j of judgements) {
    if (j.decision !== 'ACCEPTED') continue;
    const userId = byAnswer.get(j.answerId);
    accepted.set(userId, (accepted.get(userId) ?? 0) + 1);
  }
  const participants = await prisma.tournamentParticipant.findMany({
    where: { tournamentId },
    select: {
      userId: true,
      currentScoreUser: true,
      currentScoreSystem: true,
      matchStatus: true,
    },
  });

  // Каждый играет свою партию против «системы», а не против соседа:
  // applyJudgement даёт очко игроку за принятый ответ и системе за
  // непринятый, а deriveMatchStatus считает это для каждого участника
  // отдельно (apps/api/src/common/game-rules.ts, строки 73–119). Поэтому
  // несколько победителей — замысел, а не сбой, и находкой это быть не может:
  // я чуть не записал сюда проверку «победитель должен быть один», которая
  // краснела бы на каждом прогоне. Печатаем расклад, судить его человеку.
  const outcome = (s) => participants.filter((p) => p.matchStatus === s).length;
  say(
    `исходы: победили ${outcome('WON')}, проиграли ${outcome('LOST')}, ` +
      `ничья ${outcome('FINISHED')}, не доиграли ${outcome('PLAYING')} из ${participants.length}`,
  );

  // Сверка с предсказанием: приложение против отдельной реализации правил.
  //
  // Предыдущая сверка — «счёт равен числу принятых ответов» — проверяла
  // приложение им же самим: принимало ответы оно. Здесь порог, выбывание и
  // начисление посчитаны независимо, и каждый игрок сверяется поимённо.
  if (bots?.length) {
    const forecast = predictMatch(bots.length, QUESTIONS);
    const seatOf = new Map(bots.map((b, i) => [b.id, forecast.seats[i]]));
    let agreed = 0;
    for (const p of participants) {
      const seat = seatOf.get(p.userId);
      if (!seat) continue;
      if (p.currentScoreUser === seat.u && p.currentScoreSystem === seat.s && p.matchStatus === seat.st) {
        agreed += 1;
        continue;
      }
      note(
        `расходится с правилами: игрок ${p.userId.slice(0, 8)} — приложение ` +
          `${p.currentScoreUser}:${p.currentScoreSystem} ${p.matchStatus}, ` +
          `по правилам ${seat.u}:${seat.s} ${seat.st}`,
      );
    }
    say(`сошлось с предсказанием: ${agreed} из ${participants.length}`);

    // Достижение «всё решил последний ответ» живёт ровно на счёте 12:11 и
    // больше ни на каком. До этого прогона его не получал никто — просто
    // потому, что до 12 своих очков не доходил ни один игрок.
    const drama = participants.filter(
      (p) => p.currentScoreUser === MAX_SCORE && p.currentScoreSystem === MAX_SCORE - 1,
    );
    say(`счёт 12:11 (достижение за последний ответ): ${drama.length}`);
  }

  // А вот это настоящий инвариант: порог обязан останавливать начисление.
  const over = participants.filter((p) => p.currentScoreUser > MAX_SCORE);
  if (over.length) {
    note(`у ${over.length} игроков счёт больше ${MAX_SCORE} — порог не остановил начисление`);
  }
  // Зеркало того же инварианта со стороны системы: проигравший тоже обязан
  // остановиться на пороге, иначе ему продолжают начислять проигрыши после
  // выбывания — то есть он отвечает на вопросы, которых уже не играет.
  const lostOver = participants.filter((p) => p.currentScoreSystem > MAX_SCORE);
  if (lostOver.length) {
    note(
      `у ${lostOver.length} игроков счёт системы больше ${MAX_SCORE} — ` +
        `начисление продолжилось после выбывания`,
    );
  }
  for (const p of participants) {
    // Независимая проверка: счёт должен сойтись с тем, сколько раз игрок
    // ответил верно ПО БАНКУ. Решения судьи следуют банку по построению, а
    // вот автоприём приложение делает само — и если оно приняло что-то, чего
    // в банке нет, видно будет здесь.
    const byBank = rightAnswers.get(p.userId) ?? 0;
    if (p.currentScoreUser !== byBank) {
      note(
        `счёт расходится с банком: у игрока ${p.userId.slice(0, 8)} записано ` +
          `${p.currentScoreUser}, а верных ответов по банку ${byBank}`,
      );
    }

    const should = accepted.get(p.userId) ?? 0;
    if (p.currentScoreUser !== should) {
      note(
        `счёт не сходится: у игрока ${p.userId} записано ${p.currentScoreUser}, ` +
          `принято ответов ${should}`,
      );
    }
  }
}

function report(perQuestion) {
  if (!perQuestion.length) return;
  const total = perQuestion.reduce((s, q) => s + q.totalMs, 0);
  const longest = perQuestion.reduce((a, b) => (b.totalMs > a.totalMs ? b : a));
  const reading = perQuestion.reduce((s, q) => s + q.readingMs, 0) / perQuestion.length;

  console.log('\n───────── ИТОГ РЕПЕТИЦИИ ─────────');
  console.log(`сыграно вопросов: ${perQuestion.length} из ${QUESTIONS} в пуле`);
  console.log(`матч целиком:     ${(total / 60000).toFixed(1)} мин`);
  console.log(`вопрос в среднем: ${(total / perQuestion.length / 1000).toFixed(1)} с`);
  console.log(`самый долгий:     вопрос ${longest.n}, ${(longest.totalMs / 1000).toFixed(1)} с`);
  console.log(`чтение в среднем: ${(reading / 1000).toFixed(1)} с`);
  console.log(`решений за матч:  ${handWork} руками`);
  console.log(`принято само:     ${autoWork} групп точным совпадением`);
  const decisions = handWork + autoWork;
  if (decisions) {
    console.log(
      `доля ручного:     ${Math.round((handWork / decisions) * 100)}% решений дошло до человека`,
    );
  }
  const full = perQuestion.filter((q) => q.everybodyAnswered);
  console.log(
    `полным составом:  ${full.length}, из них закрылись сразу ${full.filter((q) => q.closedEarly).length}`,
  );
  const waited = perQuestion.filter((q) => !q.closedEarly);
  if (waited.length) {
    const avg = waited.reduce((s, q) => s + (q.waitedAfterJudging ?? 0), 0) / waited.length / 1000;
    console.log(
      `с молчащим:       ${waited.length}, ожидание часов в среднем ${avg.toFixed(1)} с`,
    );
  }
  console.log('──────────────────────────────────');
  if (findings.length) {
    console.log(`\nНАЙДЕНО (${findings.length}):`);
    findings.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
  } else {
    console.log('\nНичего не найдено: матч прошёл целиком и сошёлся.');
  }
}

async function main() {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('JWT_ACCESS_SECRET не задан — токены не примут');

  // Что на самом деле настроено на сервере. Без этого измерение автоприёма
  // было бы гаданием: при AUTO_ACCEPT_EXACT=0 он выключен целиком, и ноль в
  // отчёте значил бы «выключено», а не «не сработало».
  const autoAccept = process.env.AUTO_ACCEPT_EXACT;
  say(
    `настройки сервера: чтение ${process.env.READING_MS ?? 'по умолчанию'} мс, ` +
      `ответы ${process.env.ANSWERING_MS ?? 'по умолчанию'} мс, ` +
      `автоприём ${autoAccept === '0' ? 'ВЫКЛЮЧЕН' : 'включён'}` +
      `${autoAccept === undefined ? ' (переменная не задана — значит включён)' : ''}`,
  );

  await refuseIfBusy();

  if (!FLAG_YES) {
    say('ПРОБНЫЙ ХОД: матч не играется, проверяется только создание и уборка');
    const host = await makeUser('репетиция-ведущий', 'ADMIN', secret);
    const bots = [await makeUser('репетиция-игрок-1', 'USER', secret)];
    say(`создано: ведущий и ${bots.length} игрок`);
    await cleanUp();
    say('пробный ход закончен. Для настоящей репетиции добавьте --yes');
    return;
  }

  let perQuestion = [];
  try {
    const host = await makeUser('репетиция-ведущий', 'ADMIN', secret);
    const bots = [];
    for (let i = 1; i <= PLAYERS; i++) {
      bots.push(await makeUser(`репетиция-игрок-${i}`, 'USER', secret));
    }
    say(`создано: ведущий и ${bots.length} игроков`);

    ({ perQuestion } = await playMatch(host, bots));
  } finally {
    await cleanUp();
  }

  report(perQuestion);
}

main()
  .catch((err) => {
    console.error(`\nРЕПЕТИЦИЯ ПРЕРВАНА: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
