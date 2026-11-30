import { probeRedis } from './redis-probe';

describe('the Redis lamp', () => {
  it('is green only when a PING comes back, and says how fast', async () => {
    let clock = 1000;
    const probe = await probeRedis(
      async () => 'PONG',
      2000,
      () => {
        const at = clock;
        clock += 7;
        return at;
      },
    );

    expect(probe.ok).toBe(true);
    expect(probe.latencyMs).toBe(7);
    expect(probe.note).toContain('7 мс');
  });

  it('goes red when the ping is refused, and keeps the reason', async () => {
    const probe = await probeRedis(async () => {
      throw new Error('NOAUTH Authentication required');
    }, 2000);

    expect(probe.ok).toBe(false);
    expect(probe.error).toContain('NOAUTH');
  });

  it('comes back when Redis never does', async () => {
    // The case the old check could not even have: a connection that is open
    // and wedged. Without a deadline this pending promise would hold the
    // admin's health request open indefinitely.
    const started = Date.now();
    const probe = await probeRedis(() => new Promise(() => {}), 25);

    expect(probe.ok).toBe(false);
    expect(probe.error).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('never throws, whatever the client does', async () => {
    const probe = await probeRedis(() => {
      throw new Error('client is not connected');
    }, 50);

    expect(probe.ok).toBe(false);
    expect(probe.note).toContain('не отвечает');
  });

  it('drops its deadline once the ping has answered', async () => {
    // A health check runs on every refresh of the admin screen; a stray
    // two-second timer left behind per call is a leak with a schedule.
    // Asserted on the call rather than on a handle count, which differs
    // between Node versions and would make this test flaky.
    const clear = jest.spyOn(global, 'clearTimeout');
    try {
      await probeRedis(async () => 'PONG', 5000);
      expect(clear).toHaveBeenCalled();
    } finally {
      clear.mockRestore();
    }
  });
});
