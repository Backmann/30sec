import { UploadsService } from './uploads.service';
import { ALLOWED_MIME, MAX_SIZE_BYTES } from './uploads.constants';

/**
 * What a presigned upload URL actually commits the uploader to.
 *
 * A presigned URL enforces exactly the headers its signature covers, and
 * nothing else. This one covered only `host` until 30.11.2026 — so the format
 * allowlist and the size limit were advice to a client with no reason to
 * follow it: having asked for a URL as image/png and 40 KB, the same client
 * could PUT ten megabytes of text/html, and R2 would store it with that
 * content type and serve it from our own public bucket URL.
 *
 * That was fixed by signing both headers. This is what keeps it fixed, and it
 * needs no network and no credentials: signing is arithmetic, done locally,
 * and the signature is visible in the URL it produces. If `signableHeaders`
 * is ever dropped or narrowed, `X-Amz-SignedHeaders` changes and these fail.
 *
 * It is not a substitute for one real upload against R2 — nothing here can
 * tell whether the bucket, the endpoint or the keys on the server are right.
 * It is the half that can be held still automatically.
 */
describe('a presigned upload', () => {
  function service() {
    // Deliberate nonsense, and enough: a signature is computed from them, not
    // checked against anything.
    const fake: Record<string, string> = {
      R2_BUCKET: 'test-bucket',
      R2_PUBLIC_URL: 'https://files.example.invalid',
      R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      R2_ACCESS_KEY_ID: 'test-access-key-id',
      R2_SECRET_ACCESS_KEY: 'test-secret-access-key',
    };
    return new UploadsService({ get: (key: string) => fake[key] } as any);
  }

  async function presign(over: Partial<Parameters<UploadsService['getPresignedUploadUrl']>[0]> = {}) {
    const result = await service().getPresignedUploadUrl({
      category: 'question',
      contentType: 'image/png',
      contentLength: 40_000,
      ...over,
    });
    return { ...result, query: new URL(result.uploadUrl).searchParams };
  }

  it('binds the content type and the length into the signature', async () => {
    const { query } = await presign();
    const signed = (query.get('X-Amz-SignedHeaders') ?? '').split(';');

    expect(signed).toContain('content-type');
    expect(signed).toContain('content-length');
    // host as well, which was all it used to be.
    expect(signed).toContain('host');
  });

  it('signs a different type to a different signature', async () => {
    // The point of signing the type: a URL asked for as a PNG cannot be used
    // to store something else under our own public URL.
    const png = await presign({ contentType: 'image/png' });
    const webp = await presign({ contentType: 'image/webp' });
    expect(png.query.get('X-Amz-Signature')).not.toBe(webp.query.get('X-Amz-Signature'));
  });

  it('signs a different length to a different signature', async () => {
    const small = await presign({ contentLength: 40_000 });
    const large = await presign({ contentLength: 400_000 });
    expect(small.query.get('X-Amz-Signature')).not.toBe(large.query.get('X-Amz-Signature'));
  });

  it('expires, and not in a week', async () => {
    const { query } = await presign();
    const seconds = Number(query.get('X-Amz-Expires'));
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(15 * 60);
  });

  it('puts the object where its category says, under our own public URL', async () => {
    const question = await presign({ category: 'question' });
    expect(question.key).toMatch(/^questions\/[0-9a-f-]{36}\.png$/);
    expect(question.publicUrl).toBe(`https://files.example.invalid/${question.key}`);

    const avatar = await presign({ category: 'avatar', contentType: 'image/jpeg' });
    // jpeg becomes jpg, which is what every other part of the app expects.
    expect(avatar.key).toMatch(/^avatars\/[0-9a-f-]{36}\.jpg$/);
  });

  it('refuses a format that is not on the list', async () => {
    await expect(presign({ contentType: 'text/html' })).rejects.toThrow();
    await expect(presign({ contentType: 'application/pdf' })).rejects.toThrow();
    // And the list is what the rest of the application believes it is.
    expect(ALLOWED_MIME).toContain('image/png');
    expect(ALLOWED_MIME).not.toContain('text/html');
  });

  it('refuses a length that is missing, absurd or too large', async () => {
    // It was optional once, and `if (params.contentLength && …)` meant
    // omitting it skipped the limit entirely.
    await expect(presign({ contentLength: undefined as any })).rejects.toThrow();
    await expect(presign({ contentLength: 0 })).rejects.toThrow();
    await expect(presign({ contentLength: -1 })).rejects.toThrow();
    await expect(presign({ contentLength: 1.5 })).rejects.toThrow();
    await expect(presign({ contentLength: MAX_SIZE_BYTES + 1 })).rejects.toThrow();
    await expect(presign({ contentLength: MAX_SIZE_BYTES })).resolves.toBeDefined();
  });

  it('never hands out the same key twice', async () => {
    const keys = new Set<string>();
    for (let i = 0; i < 20; i++) keys.add((await presign()).key);
    expect(keys.size).toBe(20);
  });
});
