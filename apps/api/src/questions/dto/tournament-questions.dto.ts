import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { QUESTIONS_PER_TOURNAMENT } from '../../common/game-rules';

/**
 * The three bodies that moved questions in and out of a tournament while
 * being typed as inline literals — that is, while not being validated at all.
 * Admin-only routes, so this buys clear 400s rather than database 500s, and
 * an upper bound on list sizes that was not there.
 */

export class AutoFillDto {
  @IsUUID('4')
  tournamentId: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(QUESTIONS_PER_TOURNAMENT)
  count?: number;
}

export class BulkAddDto {
  @IsUUID('4')
  tournamentId: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(QUESTIONS_PER_TOURNAMENT)
  @IsUUID('4', { each: true })
  questionIds: string[];
}

export class ReorderDto {
  @IsUUID('4')
  tournamentId: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(QUESTIONS_PER_TOURNAMENT)
  @IsUUID('4', { each: true })
  orderedTqIds: string[];
}
