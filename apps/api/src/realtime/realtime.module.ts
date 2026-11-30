import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '@nestjs/config';
import { GameGateway } from './game.gateway';
import { RealtimeService } from './realtime.service';
import { GameStateStore } from './game-state.store';
import { PrismaModule } from '../prisma/prisma.module';
import { AnswerVariantsModule } from '../answer-variants/answer-variants.module';
import { LiveViewService } from './live-view.service';

@Module({
  imports: [PrismaModule, JwtModule.register({}), ConfigModule, AnswerVariantsModule],
  providers: [GameGateway, RealtimeService, GameStateStore, LiveViewService],
  exports: [RealtimeService, GameGateway, LiveViewService],
})
export class RealtimeModule {}
