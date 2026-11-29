/**
 * Which origins the browser may call this API from.
 *
 * This used to be `origin: process.env.APP_URL || '*'`, with
 * `credentials: true` beside it. That line is wrong in both directions at
 * once. If APP_URL is ever missing or misspelled in the environment — the
 * single most likely configuration mistake there is — the API starts anyway
 * and announces itself to every website on the internet. And `*` together
 * with credentials is a combination browsers refuse outright, so the fallback
 * would not even have worked: logged-in requests would start failing with a
 * CORS error that points nowhere near the cause.
 *
 * So it fails closed instead. In production a missing origin stops the
 * process at boot, loudly, where a deploy notices it — rather than three days
 * later in a bug report about cookies. Outside production the origin is
 * reflected back, which is what a local Next dev server on a changing port
 * needs.
 */
export class MissingCorsOriginError extends Error {
  constructor() {
    super(
      'APP_URL is not set. In production the API refuses to start without it, ' +
        'because the fallback would have been "allow every site on the internet". ' +
        'Set APP_URL to the site origin, e.g. APP_URL=https://30sec.org ' +
        '(several are allowed, comma-separated).',
    );
    this.name = 'MissingCorsOriginError';
  }
}

/**
 * @param env the process environment (passed in, so this is testable)
 * @returns a value for Nest's `enableCors({ origin })`
 * @throws MissingCorsOriginError in production when no origin is configured
 */
export function resolveCorsOrigin(env: {
  APP_URL?: string;
  NODE_ENV?: string;
}): string[] | boolean {
  const configured = (env.APP_URL ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);

  // A wildcard is never accepted from configuration either: it cannot work
  // with credentials, so taking it at face value would only hide the mistake.
  const usable = configured.filter((o) => o !== '*');

  if (usable.length > 0) return usable;

  if (env.NODE_ENV === 'production') throw new MissingCorsOriginError();

  // Development: reflect whatever origin asks. Nothing sensitive runs here,
  // and the alternative is a port list that goes stale.
  return true;
}
