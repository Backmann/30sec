import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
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

  /**
   * Keep this answer as also correct for the question: "засчитать и
   * запомнить". Only meaningful together with ACCEPTED, which the service
   * refuses to let slide — remembering an answer the host just rejected would
   * teach the question the opposite of what was decided.
   */
  @IsOptional()
  @IsBoolean()
  remember?: boolean;

  /** Which localization the host was looking at. Recorded, never used to filter. */
  @IsOptional()
  @IsString()
  @MaxLength(5)
  language?: string;
}
