import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { clientIp } from '../client-ip';

/**
 * Rate-limit tracker that survives the Cloudflare → nginx → API chain.
 *
 * The default ThrottlerGuard keys on `req.ip`, which — without Express's
 * `trust proxy` — is the nginx container address for EVERY request. That made
 * every limit global instead of per-client: five bad logins from one person
 * locked out the whole site, and the 60 req/min budget was shared by everyone.
 *
 * We deliberately do NOT read `X-Forwarded-For` or `CF-Connecting-IP`:
 *  - nginx APPENDS to X-Forwarded-For, so a client can prepend a fake address
 *    and rotate it to escape the limit entirely.
 *  - CF-Connecting-IP can be forged by connecting to the origin directly,
 *    bypassing Cloudflare.
 *
 * `X-Real-IP` is set by nginx itself from $remote_addr, and $remote_addr is
 * only rewritten by the real_ip module when the connection actually comes from
 * a Cloudflare range. So it is the one value a client cannot influence.
 *
 * That reasoning was right and lived only here, while `tracking.service.ts`
 * and `feedback.controller.ts` each kept their own copy doing the opposite.
 * It now lives in `../client-ip`, which this guard calls like everyone else —
 * so the next place that needs a client address has one to call instead of a
 * fourth version to write. The validation it adds matters here too: an
 * unvalidated header became the rate-limiter's key, so a client could mint a
 * fresh key per request and spend the limit without ever reusing one.
 */
@Injectable()
export class ProxyThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return clientIp(req) ?? 'unknown';
  }
}
