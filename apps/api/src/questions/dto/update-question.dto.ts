import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Was `@Body() dto: any`, on a route that writes to four tables and deletes
 * objects out of R2.
 *
 * `any` does not merely skip the checks — it switches the global
 * ValidationPipe off for this body entirely, whitelist included. Everything
 * sent arrived at the service, and anything it did not recognise reached
 * Prisma as-is or was silently ignored. It is admin-only, so this was never a
 * way in; it was a way to get a 500 from the database instead of a 400 from
 * the API, and to find out only from Sentry.
 *
 * The five fields are exactly the ones the service reads. Image URLs stay
 * free-form strings on purpose: question illustrations are sometimes
 * public-domain files from Wikimedia Commons rather than our own bucket.
 */

class QuestionLocalizationDto {
  @IsIn(['ru', 'de', 'en'], { message: 'language: ru, de или en' })
  language: string;

  @IsString()
  @MaxLength(4000)
  questionText: string;

  // Both spellings are accepted because the service accepts both.
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  correctAnswer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  correctAnswerLocalized?: string;
}

class QuestionImageDto {
  @IsString()
  @MaxLength(500)
  url: string;

  @IsString()
  @MaxLength(300)
  r2Key: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  caption?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  orderIndex?: number;
}

export class UpdateQuestionDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  theme?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuestionLocalizationDto)
  localizations?: QuestionLocalizationDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuestionImageDto)
  questionImages?: QuestionImageDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuestionImageDto)
  answerImages?: QuestionImageDto[];
}
