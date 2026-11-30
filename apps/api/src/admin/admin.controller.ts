import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { ChangeRoleDto } from './dto/change-role.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPERADMIN')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('dashboard')
  getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('logs')
  getAuditLogs(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('action') action?: string,
  ) {
    return this.adminService.getAuditLogs(
      page ? parseInt(page) : 1,
      limit ? parseInt(limit) : 50,
      action,
    );
  }

  @Get('users')
  listUsers(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('role') role?: string,
  ) {
    return this.adminService.listUsers(
      page ? parseInt(page) : 1,
      limit ? parseInt(limit) : 50,
      role,
    );
  }

  @Post('users/:id/toggle-active')
  toggleUserActive(@Param('id') id: string) {
    return this.adminService.toggleUserActive(id);
  }

  @Post('users/:id/role')
  changeUserRole(@Request() req, @Param('id') id: string, @Body() dto: ChangeRoleDto) {
    return this.adminService.changeUserRole(
      { id: req.user.sub, role: req.user.role },
      id,
      dto.role,
    );
  }

  @Get('players')
  getPlayers(@Query('search') search?: string, @Query('status') status?: any, @Query('sort') sort?: string) {
    return this.adminService.getPlayers({ search, status, sort });
  }

  @Get('players/:id')
  getPlayerDetails(@Param('id') id: string) {
    return this.adminService.getPlayerDetails(id);
  }

  @Post('recalculate-stats')
  recalculateStats() {
    return this.adminService.recalculateAllStats();
  }

  // One-off repair after wiring up the achievement hooks: grants what players
  // had already earned before those hooks existed. Safe to run again.
  @Post('recalculate-achievements')
  recalculateAchievements() {
    return this.adminService.recalculateAchievements();
  }
}

