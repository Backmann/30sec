import { MissingCorsOriginError, resolveCorsOrigin } from './cors';

describe('resolveCorsOrigin', () => {
  it('uses the configured origin', () => {
    expect(resolveCorsOrigin({ APP_URL: 'https://30sec.org', NODE_ENV: 'production' })).toEqual([
      'https://30sec.org',
    ]);
  });

  it('accepts several, comma separated, and trims them', () => {
    expect(
      resolveCorsOrigin({
        APP_URL: 'https://30sec.org, https://www.30sec.org ',
        NODE_ENV: 'production',
      }),
    ).toEqual(['https://30sec.org', 'https://www.30sec.org']);
  });

  // The whole point. The old line was `process.env.APP_URL || '*'`: one
  // missing variable and the API invited every site on the internet to make
  // credentialed requests on a visitor's behalf.
  it('refuses to start in production without an origin', () => {
    expect(() => resolveCorsOrigin({ NODE_ENV: 'production' })).toThrow(MissingCorsOriginError);
    expect(() => resolveCorsOrigin({ APP_URL: '', NODE_ENV: 'production' })).toThrow(
      MissingCorsOriginError,
    );
    expect(() => resolveCorsOrigin({ APP_URL: '   ', NODE_ENV: 'production' })).toThrow(
      MissingCorsOriginError,
    );
  });

  it('refuses a wildcard even when it is configured on purpose', () => {
    // `*` cannot work together with credentials — browsers reject the pair —
    // so honouring it would hide the mistake behind a CORS error that points
    // nowhere near the cause.
    expect(() => resolveCorsOrigin({ APP_URL: '*', NODE_ENV: 'production' })).toThrow(
      MissingCorsOriginError,
    );
  });

  it('keeps the real origins from a list that also contains a wildcard', () => {
    expect(
      resolveCorsOrigin({ APP_URL: 'https://30sec.org,*', NODE_ENV: 'production' }),
    ).toEqual(['https://30sec.org']);
  });

  it('says what to do, in the error', () => {
    // A boot failure is only an improvement over a silent wildcard if the log
    // line tells whoever reads it which variable to set.
    try {
      resolveCorsOrigin({ NODE_ENV: 'production' });
      throw new Error('expected it to throw');
    } catch (e: any) {
      expect(e.message).toContain('APP_URL');
      expect(e.message).toContain('https://30sec.org');
    }
  });

  it('reflects the origin outside production, where ports change', () => {
    expect(resolveCorsOrigin({ NODE_ENV: 'development' })).toBe(true);
    expect(resolveCorsOrigin({})).toBe(true);
  });
});
