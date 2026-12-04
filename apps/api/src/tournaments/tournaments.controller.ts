import {
  Controller, Get, Post, Patch, Delete, Param, Body, Query, UseGuards, Request,
} from '@nestjs/common';
import { TournamentsService } from './tournaments.service';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { UpdateTournamentDto } from './dto/update-tournament.dto';
import { Throttle, SkipThrottle } from '@nestjs/throttler';
import { EmailVerifiedGuard } from '../common/guards/email-verified.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RevealsAnswers } from '../common/decorators/reveals-answers.decorator';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { LiveViewService } from '../realtime/live-view.service';

@Controller('tournaments')
export class TournamentsController {
  constructor(
    private readonly tournamentsService: TournamentsService,
    private readonly liveView: LiveViewService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Get()
  findAll(@Request() req, @Query('status') status?: string) { return this.tournamentsService.findAll(req.user.sub, status); }

  // Public site-wide live indicator. Anonymous OK. NOTE: must be above @Get(':id')
  // — same NestJS routing trap that bit free-count and library-overview before.
  @Get('live/active')
  getActiveLive() {
    return this.tournamentsService.getActiveLive();
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  findOne(@Param('id') id: string, @Request() req) { return this.tournamentsService.findOne(id, req.user.sub); }

  @Get(':id/leaderboard')
  leaderboard(@Param('id') id: string) { return this.tournamentsService.leaderboard(id); }

  // Player: apply to join
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard)
  @Post(':id/join')
  join(@Param('id') id: string, @Request() req) { return this.tournamentsService.join(id, req.user.sub); }

  // Admin: approve participant
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPERADMIN')
  @Post('participants/:participantId/approve')
  approve(@Param('participantId') pid: string) { return this.tournamentsService.approveParticipant(pid); }

  // Admin: reject participant
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPERADMIN')
  @Post('participants/:participantId/reject')
  reject(@Param('participantId') pid: string) { return this.tournamentsService.rejectParticipant(pid); }

  // Admin CRUD
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post()
  create(@Body() dto: CreateTournamentDto, @Request() req) { return this.tournamentsService.create(dto, req.user.sub); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateTournamentDto) { return this.tournamentsService.update(id, dto); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post(':id/start')
  start(@Param('id') id: string) { return this.tournamentsService.start(id); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post(':id/finish')
  finish(@Param('id') id: string) { return this.tournamentsService.finish(id); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Delete(':id')
  remove(@Param('id') id: string) { return this.tournamentsService.remove(id); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Get(':id/current-question')
  getCurrentQuestion(@Param('id') id: string) { return this.tournamentsService.getCurrentQuestion(id); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post(':id/launch-question')
  launchQuestion(@Param('id') id: string) { return this.tournamentsService.launchNextQuestion(id); }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post(':id/extend-reading')
  extendReading(@Param('id') id: string) {
    const ok = this.tournamentsService.extendReading(id, 10);
    return { extended: ok, seconds: 10 };
  }

  // Открыто тем же, кому открыто продление: это управление ходом матча, а не
  // судейство. Роль JUDGE здесь не нужна — судья не ведёт часы.
  //
  // Второй копии проверки внутри быть не должно: 01.12.2026 роль открыли в
  // декораторе, а рукописная копия в сервисе продолжала отказывать. Здесь
  // декоратор и есть замок, а `closeAnsweringNow` проверяет только фазу.
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post(':id/close-question')
  closeQuestion(@Param('id') id: string) {
    const ok = this.tournamentsService.closeAnsweringNow(id);
    return { closed: ok };
  }

  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Get(':id/admin-summary')
  adminSummary(@Param('id') id: string) {
    return this.tournamentsService.getAdminSummary(id);
  }

  // The judge's only window onto the match. It carries the answers, which is
  // precisely what a judge is for — answer-disclosure.ts has counted JUDGE
  // among the privileged roles all along. Everything that CHANGES the match
  // stays with the host below: a judge who is handed this screen cannot start
  // a tournament, launch a question, extend the reading or finish the match,
  // and tournaments-roles.spec.ts holds that split still.
  @SkipThrottle()
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN', 'JUDGE')
  @Get(':id/live-state')
  getLiveState(@Param('id') id: string, @Request() req) { return this.tournamentsService.getLiveState(id, req.user.sub); }
  // Public endpoint for OBS/stream. It shows the answer pictures during the
  // judging phase — that is the reveal the audience is watching for — so it
  // declares the exemption and getPublicLive() decides the phase itself.
  @SkipThrottle()
  @RevealsAnswers()
  @Get(':id/public-live')
  getPublicLive(@Param('id') id: string) { return this.tournamentsService.getPublicLive(id); }
  // Restores a player's own screen after a reload, answer included once the
  // reveal has happened or their own answer has been ruled on. The condition
  // lives in getGameState(), via mayRevealCorrectAnswer().
  @RevealsAnswers()
  @UseGuards(JwtAuthGuard)
  @Get(':id/game-state')
  getGameState(@Param('id') id: string, @Request() req) { return this.tournamentsService.getGameState(id, req.user.sub); }

  /**
   * The whole live match, as one description, for whoever is asking.
   *
   * One route for every screen — host, player, spectator, stream overlay —
   * because the live game was built twice and neither half was complete: the
   * host's screen never listened to the socket, the player's screen never
   * polled, and a fault in either path showed up on some screens and not
   * others. The view is shaped by audience on the server, which is also what
   * lets the sixteen socket events collapse into one.
   *
   * The deadlines in it are absolute, so a client counts the seconds itself
   * and needs no message to do it — and signing in is optional, because
   * watching is.
   *
   * It carries the correct answer when the canonical rule in
   * common/answer-disclosure says the asker may have it, which is why it
   * declares the exemption and decides for itself.
   */
  @SkipThrottle()
  @RevealsAnswers()
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id/view')
  getLiveView(@Param('id') id: string, @Request() req) {
    return this.liveView.viewFor(id, {
      role: req.user?.role ?? null,
      userId: req.user?.sub ?? null,
    });
  }

  // Fill test questions
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('ADMIN', 'SUPERADMIN')
  @Post(':id/fill-test-questions')
  fillTestQuestions(@Param('id') id: string, @Request() req) { return this.tournamentsService.fillTestQuestions(id, req.user.sub); }
}
