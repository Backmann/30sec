import { IsIn, IsInt, Max, Min } from 'class-validator';
import { ALLOWED_MIME, MAX_SIZE_BYTES } from '../uploads.constants';

/**
 * These used to be inline type literals on the controller methods —
 * `@Body() body: { category: 'question' | 'answer'; contentType: string }`.
 *
 * A type literal has no runtime class, so Nest's ValidationPipe has nothing to
 * validate against and skips the body entirely, whitelist and all. The
 * annotation reads like a contract and enforces nothing: `contentLength` could
 * arrive as a string, an object, or not at all.
 *
 * `contentLength` is now required rather than optional, because the old check
 * read `if (params.contentLength && params.contentLength > MAX)` — omit the
 * field and the size limit was simply not applied.
 */
export class PresignedUploadDto {
  @IsIn(['question', 'answer'], { message: 'category должен быть "question" или "answer"' })
  category: 'question' | 'answer';

  @IsIn(ALLOWED_MIME, { message: `Неподдерживаемый формат. Разрешены: ${ALLOWED_MIME.join(', ')}` })
  contentType: string;

  @IsInt({ message: 'contentLength должен быть целым числом байт' })
  @Min(1, { message: 'Пустой файл' })
  @Max(MAX_SIZE_BYTES, {
    message: `Файл слишком большой. Максимум ${MAX_SIZE_BYTES / 1024 / 1024} MB.`,
  })
  contentLength: number;
}

export class AvatarPresignedUploadDto {
  @IsIn(ALLOWED_MIME, { message: `Неподдерживаемый формат. Разрешены: ${ALLOWED_MIME.join(', ')}` })
  contentType: string;

  @IsInt({ message: 'contentLength должен быть целым числом байт' })
  @Min(1, { message: 'Пустой файл' })
  @Max(MAX_SIZE_BYTES, {
    message: `Файл слишком большой. Максимум ${MAX_SIZE_BYTES / 1024 / 1024} MB.`,
  })
  contentLength: number;
}
