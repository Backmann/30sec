import { isIP } from 'node:net';

/**
 * Whose address we are allowed to believe.
 *
 * The rule was already written down in this project — in
 * `common/guards/proxy-throttler.guard.ts`, and correctly:
 *
 *   - nginx APPENDS to `X-Forwarded-For`
 *     (`docker/nginx/default.conf:57`, `$proxy_add_x_forwarded_for`), so the
 *     FIRST entry is whatever the client sent. Taking `.split(',')[0]` reads
 *     the client's own claim, not the client's address.
 *   - `CF-Connecting-IP` is set by Cloudflare, and nginx trusts it only from
 *     Cloudflare ranges (`real_ip_header CF-Connecting-IP`, line 25). It is
 *     NOT cleared before proxying, so a request that reaches the origin by
 *     another route carries whatever header the client wrote.
 *   - `X-Real-IP` is set by nginx itself from `$remote_addr`
 *     (`default.conf:56`), and `$remote_addr` is only rewritten when the
 *     connection really came from Cloudflare. It is the one value a client
 *     cannot influence.
 *
 * Two hand-written copies next to that rule did the opposite —
 * `tracking.service.ts` and `feedback.controller.ts` read the two forbidden
 * headers, and read them first. That is the same shape as the `JUDGE` role on
 * 01.12.2026: a rule decided in one place and a second copy that disagrees.
 * So this is a function, the throttler guard uses it too, and there is one
 * copy left.
 *
 * Validation is not decoration. The address from `tracking.service.ts` goes
 * into `geoip.lookup()`, which parses it with `ip-address@5.9.4`, and two of
 * that package's advisories are precisely "one long string stalls or crashes
 * the process" (GHSA-h3mg-xc3c-68pw, unbounded parse diagnostic;
 * GHSA-rxp7-6hxx-x8q5, quadratic zone-identifier match). The API is a single
 * Node process and the live match runs on it. There is no forward fix for
 * geoip-lite — npm offers geoip-lite@1.2.2, which is OLDER than the 1.4.10
 * installed — so the only real remedy is that no attacker-shaped string ever
 * reaches the parser.
 *
 * Hence, in this order: cap the length before anything looks at the string,
 * refuse a zone identifier outright, and then let Node's own `isIP` decide.
 * `isIP` is the authority on what an address is, it is bounded, and it is one
 * dependency fewer than any hand-written regular expression.
 */

/**
 * The longest an address can legally be as text:
 * `0000:0000:0000:0000:0000:ffff:255.255.255.255` is 45 characters. Anything
 * longer is not a truncated address, it is someone's payload — and the cap is
 * applied before any parsing so that length alone can never cost us time.
 */
const MAX_ADDRESS_CHARS = 45;

/** `::ffff:203.0.113.7` is how Node reports an IPv4 client on a dual-stack
 *  socket. geoip-lite does not understand that form and quietly finds no
 *  country for it, so the wrapper comes off here rather than at each caller. */
const IPV4_IN_IPV6 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** An address, or null — never the caller's input echoed back. */
function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length > MAX_ADDRESS_CHARS) return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  // A zone identifier (`fe80::1%eth0`) is the second of the two stalling
  // shapes, and it says nothing a geo lookup can use. Refused, not stripped:
  // an address that needs a zone is link-local, and link-local traffic does
  // not arrive from the internet.
  if (trimmed.includes('%')) return null;

  const unwrapped = IPV4_IN_IPV6.exec(trimmed);
  const candidate = unwrapped ? unwrapped[1] : trimmed;

  return isIP(candidate) === 0 ? null : candidate;
}

/**
 * The client's address, from the only places that cannot be forged.
 *
 * `X-Forwarded-For` and `CF-Connecting-IP` are deliberately not read. If
 * `X-Real-IP` is missing — a direct call to the container, or a test — the
 * socket's own address is used, which is the truth by definition.
 */
export function clientIp(req: any): string | null {
  const header = req?.headers?.['x-real-ip'];
  const fromHeader = clean(Array.isArray(header) ? header[0] : header);
  if (fromHeader) return fromHeader;

  return (
    clean(req?.ip) ??
    clean(req?.socket?.remoteAddress) ??
    clean(req?.connection?.remoteAddress)
  );
}
