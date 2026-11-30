/**
 * Whether Redis is actually answering.
 *
 * The old check read `process.env.REDIS_HOST || process.env.REDIS_URL` and
 * reported `ok: true` if either was set — that is, it checked that somebody
 * had typed an address, not that anything was listening at it. Redis holds
 * the live state of a running match (see realtime/game-state.store.ts), so
 * the one question worth asking is whether it replies.
 *
 * Two properties matter beyond "it replies", and both are asserted next door:
 *
 *   - The probe must never throw. It is one of five lamps gathered with
 *     Promise.allSettled, and a lamp that explodes takes its own panel down.
 *   - The probe must come back even when Redis does not. A socket that is
 *     open but wedged leaves PING pending forever; without a deadline the
 *     admin's health request hangs until the browser gives up, which looks
 *     exactly like the API being dead.
 */

export interface RedisProbe {
  ok: boolean;
  latencyMs?: number;
  note: string;
  error?: string;
}

/** Long enough for a loaded server, short enough to stay a health check. */
export const PING_TIMEOUT_MS = 2000;

export async function probeRedis(
  ping: () => Promise<unknown>,
  timeoutMs: number = PING_TIMEOUT_MS,
  now: () => number = Date.now,
): Promise<RedisProbe> {
  const started = now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
    // Nothing should be kept alive on this timer's account.
    if (typeof (timer as any)?.unref === 'function') (timer as any).unref();
  });

  try {
    const outcome = await Promise.race([
      ping().then(
        () => 'pong' as const,
        (err: any) => ({ failed: String(err?.message ?? err) }),
      ),
      deadline,
    ]);

    if (outcome === 'timeout') {
      return {
        ok: false,
        note: `Redis не ответил за ${timeoutMs} мс`,
        error: 'timeout',
      };
    }

    if (outcome === 'pong') {
      const latencyMs = Math.max(0, now() - started);
      return { ok: true, latencyMs, note: `отвечает, ${latencyMs} мс` };
    }

    return { ok: false, note: 'Redis не отвечает', error: outcome.failed };
  } catch (err: any) {
    // Belt and braces: whatever happens here, the panel still renders.
    return { ok: false, note: 'Redis не отвечает', error: String(err?.message ?? err) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
