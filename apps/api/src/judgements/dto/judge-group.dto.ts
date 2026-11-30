import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsEnum, IsOptional, IsString } from 'class-validator';
import { JudgementDecision } from '@prisma/client';

/**
 * One decision for every player who gave the same answer.
 *
 * The identifiers come from a group on the host's screen, so the upper bound
 * is the number of players in a match. 64 is far above that and still refuses
 * a request that asks the server to rule on a whole tournament at once.
 */
export class JudgeGroupDto {
  @IsArray()
  @ArrayNotEmpty({ message: 'Нечего оценивать: список ответов пуст' })
  @ArrayMaxSize(64, { message: 'Слишком много ответов за один раз' })
  @IsString({ each: true })
  answerIds: string[];

  @IsEnum(JudgementDecision, { message: 'Решение: ACCEPTED или REJECTED' })
  decision: JudgementDecision;

  @IsOptional()
  @IsString()
  reasonCode?: string;
}
