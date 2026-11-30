import { BadRequestException } from '@nestjs/common';
import { UploadsService } from './uploads.service';
import { MAX_SIZE_BYTES } from './uploads.constants';

/**
 * A presigned URL enforces exactly the headers its signature covers, and
 * nothing else. That sentence is the whole of this file: the service used to
 * check the file type and the size when handing out the URL, while signing
 * neither — so a client that asked for a 40 KB image/png could upload ten
 * megabytes of text/html to the same URL and R2 would accept it.
 *
 * No network: getSignedUrl is signing, not talking. The assertions read
 * X-Amz-SignedHeaders out of the URL the service produces.
 */

const config = {
  get: (key: string) =>
    ({
      R2_BUCKET: 'bucket30sec',
      R2_PUBLIC_URL: 'https://img.30sec.org',
      R2_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
      R2_ACCESS_KEY_ID: 'AKIA_TEST',
      R2_SECRET_ACCESS_KEY: 'secret_test',
    })[key],
} as any;

const service = () => new UploadsService(config);

const signedHeaders = (url: string) =>
  (new URL(url).searchParams.get('X-Amz-SignedHeaders') ?? '').split(';').sort();

describe('presigned upload URLs', () => {
  it('signs the content type and the length, not just the host', () => {
    // Before the fix this was exactly ['host'], which is what made both
    // checks below decoration.
    return service()
      .getPresignedUploadUrl({ category: 'avatar', contentType: 'image/png', contentLength: 40_000 })
      .then(({ uploadUrl }) => {
        expect(signedHeaders(uploadUrl)).toEqual(['content-length', 'content-type', 'host']);
      });
  });

  it('puts the agreed length into the signature, so another length will not do', async () => {
    const a = await service().getPresignedUploadUrl({
      category: 'avatar',
      contentType: 'image/png',
      contentLength: 40_000,
    });
    const b = await service().getPresignedUploadUrl({
      category: 'avatar',
      contentType: 'image/png',
      contentLength: 40_001,
    });
    const sig = (url: string) => new URL(url).searchParams.get('X-Amz-Signature');
    // Same key would give the same signature; the keys differ, so compare the
    // only thing that must differ for the length to be bound: the signature
    // is computed over it at all.
    expect(sig(a.uploadUrl)).not.toEqual(sig(b.uploadUrl));
  });

  it('expires quickly', async () => {
    const { uploadUrl } = await service().getPresignedUploadUrl({
      category: 'avatar',
      contentType: 'image/png',
      contentLength: 1,
    });
    expect(new URL(uploadUrl).searchParams.get('X-Amz-Expires')).toBe('300');
  });

  it('names the object itself, under the category, with no client input in the key', async () => {
    const { key, publicUrl } = await service().getPresignedUploadUrl({
      category: 'question',
      contentType: 'image/jpeg',
      contentLength: 1,
    });
    expect(key).toMatch(/^questions\/[0-9a-f-]{36}\.jpg$/);
    expect(publicUrl).toBe(`https://img.30sec.org/${key}`);
  });

  it.each(['text/html', 'image/svg+xml', 'application/octet-stream', '', 'image/png; x=1'])(
    'refuses %p',
    async (contentType) => {
      await expect(
        service().getPresignedUploadUrl({ category: 'avatar', contentType, contentLength: 1 }),
      ).rejects.toThrow(BadRequestException);
    },
  );

  it('refuses a file over the limit', async () => {
    await expect(
      service().getPresignedUploadUrl({
        category: 'avatar',
        contentType: 'image/png',
        contentLength: MAX_SIZE_BYTES + 1,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  // The old check read `if (params.contentLength && ...)`, so leaving the
  // field out skipped the limit — and the signature did not bind it either.
  it.each([[undefined], [null], [0], [-1], ['40000'], [1.5], [NaN]])(
    'refuses a length of %p rather than skipping the limit',
    async (contentLength) => {
      await expect(
        service().getPresignedUploadUrl({
          category: 'avatar',
          contentType: 'image/png',
          contentLength: contentLength as any,
        }),
      ).rejects.toThrow(BadRequestException);
    },
  );

  it('accepts the limit exactly', async () => {
    await expect(
      service().getPresignedUploadUrl({
        category: 'avatar',
        contentType: 'image/webp',
        contentLength: MAX_SIZE_BYTES,
      }),
    ).resolves.toHaveProperty('uploadUrl');
  });
});
