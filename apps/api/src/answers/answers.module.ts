import { Module } from '@nestjs/common';
import { AnswersController } from './answers.controller';
import { AnswersService } from './answers.service';
import { RealtimeModule } from '../realtime/realtime.module';
import { JudgementsModule } from '../judgements/judgements.module';

@Module({
  imports: [RealtimeModule, JudgementsModule],
  controllers: [AnswersController],
  providers: [AnswersService],
  exports: [AnswersService],
})
export class AnswersModule {}
