import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { answerKey, sameAnswer } from '../common/answer-matching';

/**
 * The answers a host has decided are also right.
 *
 * Judging was work done from scratch every time. Ruling "Бонапарт" correct
 * against a reference answer of "Наполеон" settled one answer for one player;
 * the next player to type it — later in the same match, or in any tournament
 * after it — had to be ruled on again. A variant recorded here is the same
 * single decision, kept by the question, and from then on the exact-match
 * acceptance that already exists covers it.
 *
 * Which is why there is no new kind of judgement and no second code path: a
 * variant simply widens the set of references an answer is compared against.
 * An answer accepted because of one is recorded as the exact match it is.
 */
@Injectable()
export class AnswerVariantsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Everything an answer to this question may match: the reference answers in
   * every language, and the variants the host has taught it.
   *
   * One query for the variants, one for the localizations. This runs once per
   * submitted answer, which is why the table is indexed by question.
   */
  async referencesFor(questionId: string): Promise<string[]> {
    const [localizations, variants] = await Promise.all([
      this.prisma.questionLocalization.findMany({
        where: { questionId },
        select: { correctAnswerLocalized: true },
      }),
      this.prisma.answerVariant.findMany({
        where: { questionId },
        select: { text: true },
      }),
    ]);

    return [
      ...localizations.map((l) => l.correctAnswerLocalized),
      ...variants.map((v) => v.text),
    ];
  }

  async list(questionId: string) {
    return this.prisma.answerVariant.findMany({
      where: { questionId },
      orderBy: { createdAt: 'asc' },
      include: {
        creator: { include: { profile: { select: { nickname: true } } } },
      },
    });
  }

  /**
   * Remember an answer as also correct for this question.
   *
   * Returns `created: false` rather than failing for the two cases that are
   * not mistakes: the answer is already the reference answer, so there is
   * nothing to remember, and the variant is already known — which is what a
   * second click on the same group does, and it must be harmless.
   */
  async remember(
    questionId: string,
    text: string,
    createdBy: string,
    language?: string | null,
  ): Promise<{ created: boolean; reason?: string; variant?: unknown }> {
    const trimmed = (text ?? '').trim();
    const normalized = answerKey(trimmed);
    if (!normalized) {
      throw new BadRequestException('Пустой ответ запомнить нельзя');
    }

    const question = await this.prisma.question.findUnique({
      where: { id: questionId },
      include: { localizations: { select: { correctAnswerLocalized: true } } },
    });
    if (!question) throw new NotFoundException('Вопрос не найден');

    const isReference = question.localizations.some((l) =>
      sameAnswer(trimmed, l.correctAnswerLocalized),
    );
    if (isReference) {
      return { created: false, reason: 'Это и есть эталонный ответ' };
    }

    const existing = await this.prisma.answerVariant.findUnique({
      where: { questionId_normalized: { questionId, normalized } },
    });
    if (existing) {
      return { created: false, reason: 'Такой вариант уже запомнен', variant: existing };
    }

    const variant = await this.prisma.answerVariant.create({
      data: {
        questionId,
        language: language ?? null,
        text: trimmed,
        normalized,
        createdBy,
      },
    });

    return { created: true, variant };
  }

  async remove(id: string) {
    const variant = await this.prisma.answerVariant.findUnique({ where: { id } });
    if (!variant) throw new NotFoundException('Вариант не найден');
    await this.prisma.answerVariant.delete({ where: { id } });
    return { removed: true, questionId: variant.questionId };
  }
}
