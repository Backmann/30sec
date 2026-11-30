import { Controller, Post, Body, UseGuards, Delete, Param } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UploadsService } from './uploads.service';
import { AvatarPresignedUploadDto, PresignedUploadDto } from './dto/presigned-upload.dto';
@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  // Admin-only: upload question/answer images.
  // The hand-written checks that used to be here are gone: the DTO is a class
  // now, so ValidationPipe actually validates it. An inline type literal has
  // no runtime class, which is why it was validating nothing at all.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPERADMIN')
  @Post('presigned')
  async getPresigned(@Body() dto: PresignedUploadDto) {
    return this.uploads.getPresignedUploadUrl(dto);
  }

  // Any logged-in user: upload their avatar
  @UseGuards(JwtAuthGuard)
  @Post('avatar-presigned')
  async getAvatarPresigned(@Body() dto: AvatarPresignedUploadDto) {
    return this.uploads.getPresignedUploadUrl({ category: 'avatar', ...dto });
  }

  // Admin-only: delete arbitrary object
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN', 'SUPERADMIN')
  @Delete(':key')
  async delete(@Param('key') key: string) {
    return this.uploads.deleteObject(decodeURIComponent(key));
  }
}
