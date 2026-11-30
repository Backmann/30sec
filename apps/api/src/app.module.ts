import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ProxyThrottlerGuard } from './common/guards/proxy-throttler.guard';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { PlayerStatsModule } from './player-stats/player-stats.module';
import { AuthModule } from './auth/auth.module';
import { TournamentsModule } from './tournaments/tournaments.module';
import { QuestionsModule } from './questions/questions.module';
import { AnswersModule } from './answers/answers.module';
import { JudgementsModule } from './judgements/judgements.module';
import { AnswerVariantsModule } from './answer-variants/answer-variants.module';
import { ProfilesModule } from './profiles/profiles.module';
import { RanksModule } from './ranks/ranks.module';
import { SpectatorsModule } from './spectators/spectators.module';
import { ReactionsModule } from './reactions/reactions.module';
import { VotesModule } from './votes/votes.module';
import { TrackingModule } from './tracking/tracking.module';
import { AchievementsModule } from './achievements/achievements.module';
import { FeedbackModule } from './feedback/feedback.module';
import { HealthModule } from './health/health.module';
import { AdminModule } from './admin/admin.module';
import { RealtimeModule } from './realtime/realtime.module';
import { UploadsModule } from './uploads/uploads.module';
import { MailModule } from './mail/mail.module';
import { NotificationsModule } from './notifications/notifications.module';
import { QueueModule } from './queues/queue.module';
import { TournamentRequestsModule } from './tournament-requests/tournament-requests.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' }),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      /**
       * The budget one address gets per minute.
       *
       * It was 60, and a tournament is played by a room of people who are
       * usually behind one address. Count what that room spends in a minute:
       * a player's screen asks for the tournament and the game state once per
       * question and submits one answer — three requests a question, so eight
       * players are about thirty a minute. A spectator's screen polls every
       * four seconds, which is fifteen a minute each. Four spectators on the
       * same wifi and the room is over sixty — and what gets refused is
       * whatever happens next, which can be somebody's answer.
       *
       * So the default is four times what it was. It still refuses a flood,
       * and the routes worth protecting tightly — signing in, registering,
       * resetting a password — carry their own much smaller limits of five or
       * three a minute, which this does not touch.
       *
       * The proper fix is a budget per account rather than per address, which
       * needs the limiter to know who is asking before the authentication
       * guard has run. Until then this is the number that keeps a room of
       * eight from running out of it.
       */
      useFactory: (config: ConfigService) => ([{
        ttl: (config.get<number>('RATE_LIMIT_TTL') || 60) * 1000,
        limit: config.get<number>('RATE_LIMIT_LIMIT') || 240,
      }]),
    }),
    PrismaModule,
    PlayerStatsModule,
    AuthModule,
    TournamentsModule,
    QuestionsModule,
    AnswersModule,
    JudgementsModule,
    AnswerVariantsModule,
    ProfilesModule,
    RanksModule,
    SpectatorsModule,
    ReactionsModule,
    VotesModule,
    TrackingModule,
    AchievementsModule,
    FeedbackModule,
    HealthModule,
    AdminModule,
    UploadsModule,
    RealtimeModule,
    MailModule,
    NotificationsModule,
    QueueModule,
    TournamentRequestsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ProxyThrottlerGuard }],
})
export class AppModule {}
