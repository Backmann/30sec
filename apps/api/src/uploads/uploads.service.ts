import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'crypto';

import { ALLOWED_MIME, MAX_SIZE_BYTES, PRESIGN_TTL_SECONDS } from './uploads.constants';

@Injectable()
export class UploadsService {
  private s3: S3Client;
  private bucket: string;
  private publicUrl: string;

  constructor(private config: ConfigService) {
    this.bucket = config.get<string>('R2_BUCKET') || '';
    this.publicUrl = config.get<string>('R2_PUBLIC_URL') || '';
    this.s3 = new S3Client({
      region: 'auto',
      endpoint: config.get<string>('R2_ENDPOINT'),
      credentials: {
        accessKeyId: config.get<string>('R2_ACCESS_KEY_ID') || '',
        secretAccessKey: config.get<string>('R2_SECRET_ACCESS_KEY') || '',
      },
    });
  }

  /**
   * A presigned PUT the browser uses to upload straight to R2.
   *
   * The two checks below used to be the whole story, and they were theatre.
   * A presigned URL enforces exactly the headers its signature covers, and
   * this one covered only `host`: `X-Amz-SignedHeaders=host`, verified by
   * generating one. So the format allowlist and the size limit were advice to
   * a client that had no reason to follow it. Having asked for a URL as
   * image/png and 40 KB, the same client could PUT ten megabytes of
   * text/html, and R2 would store it with that content type and serve it from
   * our own public bucket URL.
   *
   * Both values are now part of the signature (`signableHeaders`), so R2
   * itself refuses an upload whose type or length differs from what was
   * agreed. ContentLength is required for that reason — as an optional field
   * it read `if (params.contentLength && ...)`, and omitting it skipped the
   * limit entirely.
   *
   * The checks are kept as well as signed: they answer with a clear 400 at
   * the moment of asking, rather than an opaque SignatureDoesNotMatch from R2
   * at the moment of uploading.
   */
  async getPresignedUploadUrl(params: {
    category: 'question' | 'answer' | 'avatar';
    contentType: string;
    contentLength: number;
  }) {
    if (!ALLOWED_MIME.includes(params.contentType)) {
      throw new BadRequestException(`Неподдерживаемый формат. Разрешены: ${ALLOWED_MIME.join(', ')}`);
    }
    if (!Number.isInteger(params.contentLength) || params.contentLength < 1) {
      throw new BadRequestException('contentLength обязателен и должен быть числом байт');
    }
    if (params.contentLength > MAX_SIZE_BYTES) {
      throw new BadRequestException(`Файл слишком большой. Максимум ${MAX_SIZE_BYTES / 1024 / 1024} MB.`);
    }

    const ext = params.contentType.split('/')[1] === 'jpeg' ? 'jpg' : params.contentType.split('/')[1];
    const key = `${params.category}s/${randomUUID()}.${ext}`;

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    });

    const uploadUrl = await getSignedUrl(this.s3, command, {
      expiresIn: PRESIGN_TTL_SECONDS,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
    const publicUrl = `${this.publicUrl}/${key}`;

    return { uploadUrl, publicUrl, key };
  }

  /**
   * True if `url` is an object in our own bucket.
   *
   * Used to refuse an avatar that points anywhere else. A profile avatar is
   * shown on a public player page, so a URL chosen by the account holder is a
   * URL every visitor's browser is made to fetch: an image host of their
   * choosing learns the IP of everyone who looks at that profile, the picture
   * can be swapped for something else after the fact, and nothing about it is
   * ours to take down.
   */
  isOwnBucketUrl(url: string): boolean {
    if (!this.publicUrl) return false;
    return url.startsWith(`${this.publicUrl}/`) && !url.slice(this.publicUrl.length + 1).includes('..');
  }

  // Delete object from bucket
  async deleteObject(key: string) {
    const cmd = new DeleteObjectCommand({ Bucket: this.bucket, Key: key });
    await this.s3.send(cmd);
    return { deleted: true, key };
  }

  // Extract R2 key from full public URL
  extractKey(url: string): string | null {
    if (!url || !this.publicUrl) return null;
    if (!url.startsWith(this.publicUrl)) return null;
    return url.slice(this.publicUrl.length + 1); // +1 for leading slash
  }
}
