/**
 * Whether an avatar URL is allowed to be stored.
 *
 * `avatarUrl` on the profile was a free-form string with a 500-character
 * limit, settable by the account holder — and it is rendered on their public
 * player page, which anyone can open. So it was not really a picture setting;
 * it was permission for one account to make every visitor's browser fetch a
 * URL of its choosing. An image host picked by that account learns the IP and
 * user agent of everyone who views the profile, the file behind the URL can be
 * swapped for something else the day after it is approved, and none of it is
 * ours to take down.
 *
 * The upload flow already puts avatars in our own R2 bucket and hands back
 * that public URL, so nothing legitimate needs any other origin.
 *
 * An unchanged value is accepted whatever it looks like. Rows written before
 * this rule — a bucket URL in an older form, say — must not make every
 * profile save fail for someone who never touched their picture. That is the
 * same mistake the nickname rule made once already: a stricter rule than the
 * one things were created under, applied to a field the person had not
 * edited.
 */
export function isAllowedAvatarUrl(
  candidate: string,
  publicUrl: string | undefined,
  current?: string | null,
): boolean {
  if (current && candidate === current) return true;
  if (!publicUrl) return false;

  const prefix = publicUrl.replace(/\/+$/, '') + '/';
  if (!candidate.startsWith(prefix)) return false;

  // `https://bucket.example/..%2F..%2Fx` and friends: the key must stay a key.
  const key = candidate.slice(prefix.length);
  if (key.length === 0) return false;
  let decoded = key;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    return false;
  }
  return !decoded.includes('..') && !decoded.includes('\\');
}
