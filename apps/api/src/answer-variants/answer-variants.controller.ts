import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { AnswerVariantsService } from './answer-variants.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

export class RememberVariantDto {
  @IsString()
  questionId: string;

  // 50 is what a player can submit, so a longer variant could never match one.
  @IsString()
  @Length(1, 50, { message: 'Вариант ответа: от 1 до 50 символов' })
  text: string;

  @IsOptional()
  @IsString()
  @MaxLength(5)
  language?: string;
}

/**
 * The question's own list of answers that count as correct.
 *
 * Admin and judge only, like judging itself: these decide who gets a point,
 * and a player able to add one could award themselves the match. This is also
 * why they are not part of any question payload a player can fetch — the list
 * is the answer, spelled several ways.
 */
@Controller('answer-variants')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPERADMIN', 'JUDGE')
export class AnswerVariantsController {
  constructor(private readonly variants: AnswerVariantsService) {}

  @Get('question/:questionId')
  list(@Param('questionId') questionId: string) {
    return this.variants.list(questionId);
  }

  @Post()
  remember(@Body() dto: RememberVariantDto, @Request() req) {
    return this.variants.remember(dto.questionId, dto.text, req.user.sub, dto.language);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.variants.remove(id);
  }
}
