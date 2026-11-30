import { prisma } from '../../test/setup-integration';
import { makeAdmin, makeQuestion } from '../../test/factories';
import { AnswerVariantsService } from './answer-variants.service';

/**
 * The answers a host has taught a question.
 *
 * Against a real database on purpose: what matters here is that the question
 * cannot end up with two of the same variant, and that uniqueness is a unique
 * index over the normalized form — a rule the TypeScript cannot state and a
 * stub cannot enforce. A host under time pressure clicking twice is the
 * normal case, not the exceptional one.
 */
describe('AnswerVariantsService (integration)', () => {
  const service = () => new AnswerVariantsService(prisma as any);

  async function setUp() {
    const admin = await makeAdmin(prisma);
    const question = await makeQuestion(prisma, admin.id, {
      localizations: {
        create: {
          language: 'ru',
          questionText: 'Кто проиграл при Ватерлоо?',
          correctAnswerLocalized: 'Наполеон',
        },
      },
    });
    return { admin, question };
  }

  it('remembers an answer the host accepted', async () => {
    const { admin, question } = await setUp();
    const result = await service().remember(question.id, 'Бонапарт', admin.id, 'ru');

    expect(result.created).toBe(true);
    const stored = await prisma.answerVariant.findMany({ where: { questionId: question.id } });
    expect(stored).toHaveLength(1);
    expect(stored[0].text).toBe('Бонапарт');
    expect(stored[0].normalized).toBe('бонапарт');
    expect(stored[0].createdBy).toBe(admin.id);
    expect(stored[0].language).toBe('ru');
  });

  it('is harmless when the host clicks twice', async () => {
    const { admin, question } = await setUp();
    await service().remember(question.id, 'Бонапарт', admin.id, 'ru');
    const second = await service().remember(question.id, 'Бонапарт', admin.id, 'ru');

    expect(second.created).toBe(false);
    expect(second.reason).toContain('уже');
    expect(await prisma.answerVariant.count({ where: { questionId: question.id } })).toBe(1);
  });

  it('treats a different spelling of the same variant as the same variant', async () => {
    // The uniqueness is the comparison the match actually makes, not the
    // characters typed. Otherwise the list fills up with "Бонапарт",
    // "бонапарт" and "Бонапарт!" and none of them adds anything.
    const { admin, question } = await setUp();
    await service().remember(question.id, 'Бонапарт', admin.id, 'ru');
    const again = await service().remember(question.id, '  бонапарт! ', admin.id, 'ru');

    expect(again.created).toBe(false);
    expect(await prisma.answerVariant.count({ where: { questionId: question.id } })).toBe(1);
  });

  it('refuses to remember the reference answer itself', async () => {
    // Nothing to remember: it already matches. Worth saying rather than
    // storing, so the list stays a list of what a human decided.
    const { admin, question } = await setUp();
    const result = await service().remember(question.id, 'наполеон', admin.id, 'ru');

    expect(result.created).toBe(false);
    expect(result.reason).toContain('эталон');
    expect(await prisma.answerVariant.count({ where: { questionId: question.id } })).toBe(0);
  });

  it('refuses an empty variant', async () => {
    const { admin, question } = await setUp();
    await expect(service().remember(question.id, '   ', admin.id, 'ru')).rejects.toThrow();
    await expect(service().remember(question.id, '...', admin.id, 'ru')).rejects.toThrow();
  });

  it('refuses a question that does not exist', async () => {
    const { admin } = await setUp();
    await expect(
      service().remember('00000000-0000-0000-0000-000000000000', 'Бонапарт', admin.id, 'ru'),
    ).rejects.toThrow();
  });

  it('offers the variants alongside the reference answers', async () => {
    // This list is what an answer is compared against — one call, both
    // sources, so the automatic acceptance and the host's screen can never
    // disagree about what counts as an exact match.
    const { admin, question } = await setUp();
    await service().remember(question.id, 'Бонапарт', admin.id, 'ru');

    const references = await service().referencesFor(question.id);
    expect(references).toContain('Наполеон');
    expect(references).toContain('Бонапарт');
  });

  it('forgets one on request, and keeps the rest', async () => {
    const { admin, question } = await setUp();
    const first = await service().remember(question.id, 'Бонапарт', admin.id, 'ru');
    await service().remember(question.id, 'Наполеон I', admin.id, 'ru');

    await service().remove((first.variant as any).id);

    const left = await prisma.answerVariant.findMany({ where: { questionId: question.id } });
    expect(left.map((v) => v.text)).toEqual(['Наполеон I']);
  });

  it('goes away with the question it belongs to', async () => {
    const { admin, question } = await setUp();
    await service().remember(question.id, 'Бонапарт', admin.id, 'ru');

    await prisma.question.delete({ where: { id: question.id } });

    expect(await prisma.answerVariant.count({ where: { questionId: question.id } })).toBe(0);
  });
});
