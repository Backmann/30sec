import { Module } from '@nestjs/common';
import { AnswerVariantsController } from './answer-variants.controller';
import { AnswerVariantsService } from './answer-variants.service';

@Module({
  controllers: [AnswerVariantsController],
  providers: [AnswerVariantsService],
  exports: [AnswerVariantsService],
})
export class AnswerVariantsModule {}
