import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';
import { AnswerDisclosureInterceptor } from './answer-disclosure.interceptor';
import { REVEALS_ANSWERS_KEY } from '../decorators/reveals-answers.decorator';

/**
 * The last door. Everything else in this family is a decision; this is the
 * thing that actually holds the answer back when a handler forgets to.
 */

const BODY = {
  tournamentQuestions: [
    {
      question: {
        localizations: [{ language: 'ru', questionText: 'Вопрос', correctAnswerLocalized: 'СЕКРЕТ' }],
        answerImages: [{ url: 'https://example.invalid/answer.png' }],
      },
    },
  ],
};

function context(opts: { type?: string; user?: unknown } = {}): ExecutionContext {
  return {
    getType: () => opts.type ?? 'http',
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => ({ user: opts.user }) }),
  } as unknown as ExecutionContext;
}

const handler: CallHandler = { handle: () => of(BODY) };

function interceptor(reveals: boolean) {
  const reflector = new Reflector();
  jest
    .spyOn(reflector, 'getAllAndOverride')
    .mockImplementation((key) => (key === REVEALS_ANSWERS_KEY ? (reveals as any) : undefined));
  return new AnswerDisclosureInterceptor(reflector);
}

async function run(int: AnswerDisclosureInterceptor, ctx: ExecutionContext) {
  return firstValueFrom(int.intercept(ctx, handler));
}

describe('AnswerDisclosureInterceptor', () => {
  it('strips the answer for a signed-in player', async () => {
    const out: any = await run(interceptor(false), context({ user: { role: 'USER' } }));
    expect(JSON.stringify(out)).not.toContain('СЕКРЕТ');
    expect(out.tournamentQuestions[0].question.answerImages).toBeUndefined();
    // And leaves the question itself alone.
    expect(out.tournamentQuestions[0].question.localizations[0].questionText).toBe('Вопрос');
  });

  it('strips the answer for a request with no user at all', async () => {
    const out: any = await run(interceptor(false), context({}));
    expect(JSON.stringify(out)).not.toContain('СЕКРЕТ');
  });

  it('strips the answer when the role is one it does not know', async () => {
    // A role added to the enum later, or a token from an older deploy: the
    // default has to be "no".
    const out: any = await run(interceptor(false), context({ user: { role: 'MODERATOR' } }));
    expect(JSON.stringify(out)).not.toContain('СЕКРЕТ');
  });

  it.each(['ADMIN', 'SUPERADMIN', 'JUDGE'])('leaves the answer for %s', async (role) => {
    const out: any = await run(interceptor(false), context({ user: { role } }));
    expect(out).toBe(BODY);
  });

  it('leaves the answer on a route that declares @RevealsAnswers()', async () => {
    const out: any = await run(interceptor(true), context({ user: { role: 'USER' } }));
    expect(out).toBe(BODY);
  });

  it('does not touch websocket payloads', async () => {
    // `judgements_revealed` carries the answer to everyone watching, which is
    // the point of the reveal. Redacting it would break the game.
    const out: any = await run(interceptor(false), context({ type: 'ws' }));
    expect(out).toBe(BODY);
  });

  it('passes a response that holds no answer through unchanged in content', async () => {
    const plain = { items: [{ nickname: 'player', score: 7 }], when: new Date(0) };
    const int = interceptor(false);
    const out: any = await firstValueFrom(
      int.intercept(context({ user: { role: 'USER' } }), { handle: () => of(plain) }),
    );
    expect(out).toEqual(plain);
    expect(out.when).toBeInstanceOf(Date);
  });
});
