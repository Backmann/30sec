import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { QuestionsService } from './questions.service';
import { CreateQuestionDto } from './dto/create-question.dto';
import { AddToTournamentDto } from './dto/add-to-tournament.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UpdateQuestionDto } from './dto/update-question.dto';
import { AutoFillDto, BulkAddDto, ReorderDto } from './dto/tournament-questions.dto';

@Controller('questions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPERADMIN')
export class QuestionsController {
  constructor(private readonly questionsService: QuestionsService) {}

  @Post()
  create(@Body() dto: CreateQuestionDto, @Request() req) {
    return this.questionsService.create(dto, req.user.sub);
  }

  @Get()
  findAll(
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('onlyUnused') onlyUnused?: string,
    @Query('sort') sort?: 'new' | 'old',
    @Query('location') location?: 'library' | 'archive' | 'all',
    @Query('tournamentId') tournamentId?: string,
  ) {
    return this.questionsService.findAll({
      status,
      search,
      onlyUnused: onlyUnused === 'true',
      sort,
      location,
      tournamentId,
    });
  }

  @Get('archive/tournaments')
  archiveTournaments() {
    return this.questionsService.archiveTournaments();
  }

  @Get('library-overview')
  libraryOverview(@Query('referenceLang') referenceLang?: string) {
    return this.questionsService.libraryOverview(referenceLang || 'ru');
  }

  // NOTE: any literal-path GET MUST come before @Get(':id') — otherwise
  // 'free-count' is captured as the :id param and Prisma throws 404/500.
  @Get('free-count')
  freeCount() {
    return this.questionsService.countFreeQuestions().then(count => ({ count }));
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.questionsService.findOne(id);
  }

  @Post('add-to-tournament')
  addToTournament(@Body() dto: AddToTournamentDto & { force?: boolean }) {
    return this.questionsService.addToTournament(dto);
  }

  @Post('auto-fill-tournament')
  @Roles('ADMIN', 'SUPERADMIN')
  autoFill(@Body() body: AutoFillDto) {
    return this.questionsService.autoFillTournament(body.tournamentId, body.count || 23);
  }

  @Post('bulk-add-to-tournament')
  bulkAdd(@Body() body: BulkAddDto) {
    return this.questionsService.bulkAddToTournament(body.tournamentId, body.questionIds);
  }

  @Get(':id/archive-details')
  archiveDetails(@Param('id') id: string) {
    return this.questionsService.archiveDetails(id);
  }

  @Post(':id/return-to-library')
  returnToLibrary(@Param('id') id: string) {
    return this.questionsService.returnToLibrary(id);
  }

  @Delete('tournament-question/:tqId')
  removeFromTournament(@Param('tqId') tqId: string) {
    return this.questionsService.removeFromTournament(tqId);
  }

  @Post("reorder-in-tournament")
  reorderInTournament(@Body() dto: ReorderDto) {
    return this.questionsService.reorderInTournament(dto.tournamentId, dto.orderedTqIds);
  }
  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateQuestionDto) {
    return this.questionsService.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.questionsService.remove(id);
  }
}
