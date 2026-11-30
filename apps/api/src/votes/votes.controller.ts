import { Body, Controller, Get, Param, Post, UseGuards, Request } from '@nestjs/common';
import { VotesService } from './votes.service';
import { EmailVerifiedGuard } from '../common/guards/email-verified.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RevealsAnswers } from '../common/decorators/reveals-answers.decorator';
import { CastVoteDto } from './dto/cast-vote.dto';

@Controller('votes')
export class VotesController {
  constructor(private readonly votes: VotesService) {}

  // Public: view results. The archive of a finished match shows its answers,
  // which is why this route is exempt — but only getResults() may decide when,
  // and it waits until the match is no longer running.
  @RevealsAnswers()
  @Get('results/:tournamentId')
  getResults(@Param('tournamentId') tournamentId: string) {
    return this.votes.getResults(tournamentId);
  }

  // Authorized: cast or toggle vote
  @UseGuards(JwtAuthGuard, EmailVerifiedGuard)
  @Post()
  cast(@Body() dto: CastVoteDto, @Request() req) {
    return this.votes.castVote(req.user.sub, dto.tournamentId, dto.questionId);
  }

  // Authorized: get my vote
  @UseGuards(JwtAuthGuard)
  @Get('my-vote/:tournamentId')
  myVote(@Param('tournamentId') tournamentId: string, @Request() req) {
    return this.votes.getMyVote(req.user.sub, tournamentId);
  }
}
