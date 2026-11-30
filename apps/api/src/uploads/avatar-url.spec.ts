import { isAllowedAvatarUrl } from './avatar-url';

const BUCKET = 'https://img.30sec.org';

describe('isAllowedAvatarUrl', () => {
  it('accepts an object in our own bucket', () => {
    expect(isAllowedAvatarUrl(`${BUCKET}/avatars/abc.jpg`, BUCKET)).toBe(true);
  });

  it('tolerates a trailing slash in the configured bucket url', () => {
    expect(isAllowedAvatarUrl(`${BUCKET}/avatars/abc.jpg`, `${BUCKET}/`)).toBe(true);
  });

  // The point of the rule. A profile avatar is rendered on a public player
  // page, so a URL the account holder chooses is a URL every visitor's
  // browser is made to fetch.
  it.each([
    'https://evil.example/pixel.gif',
    'http://img.30sec.org/avatars/a.jpg', // our host, wrong scheme
    'https://img.30sec.org.evil.example/avatars/a.jpg',
    'https://img.30sec.orgevil/avatars/a.jpg',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'javascript:alert(1)',
    '//evil.example/a.jpg',
    '',
  ])('refuses %p', (candidate) => {
    expect(isAllowedAvatarUrl(candidate, BUCKET)).toBe(false);
  });

  it('refuses the bucket root with no key', () => {
    expect(isAllowedAvatarUrl(`${BUCKET}/`, BUCKET)).toBe(false);
  });

  it('refuses a key that climbs out of its prefix, encoded or not', () => {
    expect(isAllowedAvatarUrl(`${BUCKET}/../secrets/x.jpg`, BUCKET)).toBe(false);
    expect(isAllowedAvatarUrl(`${BUCKET}/%2e%2e%2fsecrets/x.jpg`, BUCKET)).toBe(false);
    expect(isAllowedAvatarUrl(`${BUCKET}/avatars%5c..%5cx.jpg`, BUCKET)).toBe(false);
  });

  it('survives a key that is not valid percent-encoding', () => {
    expect(isAllowedAvatarUrl(`${BUCKET}/avatars/%zz.jpg`, BUCKET)).toBe(false);
  });

  // Rows written before this rule must not make every profile save fail for
  // somebody who never touched their picture — the same mistake the nickname
  // rule made once already.
  it('accepts an unchanged value, whatever it looks like', () => {
    const old = 'https://pub-123.r2.dev/avatars/legacy.jpg';
    expect(isAllowedAvatarUrl(old, BUCKET, old)).toBe(true);
  });

  it('still refuses a changed value even when an old one exists', () => {
    expect(
      isAllowedAvatarUrl('https://evil.example/pixel.gif', BUCKET, 'https://pub-123.r2.dev/a.jpg'),
    ).toBe(false);
  });

  it('refuses everything when the bucket url is not configured', () => {
    // Fail closed: without R2_PUBLIC_URL there is nothing to compare against,
    // and "allow anything" is the wrong side to land on.
    expect(isAllowedAvatarUrl(`${BUCKET}/avatars/a.jpg`, undefined)).toBe(false);
    expect(isAllowedAvatarUrl(`${BUCKET}/avatars/a.jpg`, '')).toBe(false);
  });
});
