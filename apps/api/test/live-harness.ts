import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { io, Socket } from 'socket.io-client';

/**
 * Boots the real API — the whole of it — and gives a test real clients to
 * play against it with.
 *
 * The integration tests next door build services by hand with stubs, which is
 * the right shape for a rule about one service. It cannot show the thing that
 * actually breaks in a live match: that the host's screen and a player's
 * screen are fed by two different transports, and that what one sees and when
 * is the whole of the game. For that you need the gateway running, real
 * sockets attached, real timers, real Redis, and the same global pipeline
 * production uses — which is why configureApp lives in src/app.setup rather
 * than inside bootstrap().
 *
 * The durations come down to a fraction of a second (READING_MS /
 * ANSWERING_MS), so 23 questions replay in seconds instead of nineteen
 * minutes. Everything else is the real thing.
 */

const TEST_DATABASE_URL = 'postgresql://test:test@postgres-test:5432/sec30_test?schema=public';
const TEST_REDIS_URL = 'redis://redis-test:6379';

/**
 * Set before AppModule is imported: GameGateway reads APP_URL in its
 * decorator, which runs at import time, and ConfigModule snapshots the
 * environment when the module is built.
 */
function prepareEnvironment() {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.APP_URL = 'http://127.0.0.1';
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-not-used-anywhere-else';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-not-used-anywhere-else';
  process.env.JWT_ACCESS_EXPIRES_IN = '15m';
  process.env.JWT_REFRESH_EXPIRES_IN = '30d';

  // A match is 8 players × 23 questions of answers and rulings, all from one
  // address. The limiter is doing its job; it just is not what this is testing.
  process.env.RATE_LIMIT_TTL = '1';
  process.env.RATE_LIMIT_LIMIT = '1000000';

  // The clock the whole replay runs on.
  process.env.READING_MS = process.env.READING_MS ?? '200';
  process.env.ANSWERING_MS = process.env.ANSWERING_MS ?? '400';

  delete process.env.SENTRY_DSN;
}

export interface LiveApi {
  app: INestApplication;
  url: string;
  prisma: PrismaClient;
  /** A usable access token for a user id, minted the way the API mints them. */
  tokenFor(userId: string, email: string, role: string): Promise<string>;
  stop(): Promise<void>;
}

/**
 * Boots the application, optionally on a port of the caller's choosing.
 *
 * A fixed port is what makes a restart testable: the production container
 * comes back on the same address, so the clients' reconnection finds it. With
 * a random port the second boot would be a different server as far as every
 * client is concerned, and the thing being tested — that a question in flight
 * survives the process dying — would not be the thing being measured.
 */
export async function startLiveApi(opts: { port?: number } = {}): Promise<LiveApi> {
  prepareEnvironment();

  // Imported here, after the environment is set.
  const { Test } = await import('@nestjs/testing');
  const { AppModule } = await import('../src/app.module');
  const { configureApp } = await import('../src/app.setup');
  const { JwtService } = await import('@nestjs/jwt');

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app, { cors: false });
  await app.init();
  await app.listen(opts.port ?? 0, '127.0.0.1');

  const url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  const jwt = app.get(JwtService);
  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  await prisma.$connect();

  return {
    app,
    url,
    prisma,
    // Minted rather than obtained by logging in: POST /auth/login allows five
    // attempts a minute per address, and nine accounts signing in from
    // 127.0.0.1 would exhaust that before the match began. The login path has
    // its own tests; this one is about the match.
    tokenFor: async (sub, email, role) =>
      jwt.signAsync({ sub, email, role }, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: '1h' }),
    stop: async () => {
      await prisma.$disconnect();
      await app.close();
    },
  };
}

/** Empties every table. Same guard as the integration setup: never the real database. */
export async function truncateAll(prisma: PrismaClient) {
  const [{ current_database }] = await prisma.$queryRaw<Array<{ current_database: string }>>`
    SELECT current_database()
  `;
  if (current_database !== 'sec30_test') {
    throw new Error(`Pointed at "${current_database}", not sec30_test. Refusing to truncate.`);
  }
  const rows = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables
     WHERE schemaname = 'public' AND tablename NOT LIKE '_prisma%'
  `;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export interface SeenEvent {
  at: number;
  name: string;
  payload: any;
}

/**
 * One connected screen — a player, a spectator or the host's admin view.
 *
 * It records every event it is sent, with the moment it arrived. The
 * assertions that matter are about order and timing ("nobody saw the answer
 * before the reveal"), and those can only be made against a recording.
 */
export class Watcher {
  readonly seen: SeenEvent[] = [];
  private socket: Socket;

  private constructor(socket: Socket, readonly name: string) {
    this.socket = socket;
  }

  static async connect(url: string, name: string, token?: string): Promise<Watcher> {
    const socket = io(url, {
      transports: ['websocket'],
      auth: token ? { token } : {},
      forceNew: true,
      reconnection: false,
    });
    const watcher = new Watcher(socket, name);

    socket.onAny((event: string, payload: any) => {
      watcher.seen.push({ at: Date.now(), name: event, payload });
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${name}: socket did not connect`)), 5000);
      socket.on('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.on('connect_error', (err) => {
        clearTimeout(timer);
        reject(new Error(`${name}: ${err.message}`));
      });
    });

    return watcher;
  }

  joinTournament(tournamentId: string) {
    this.socket.emit('join_tournament', { tournamentId });
  }

  joinAdmin(tournamentId: string) {
    this.socket.emit('join_admin', { tournamentId });
  }

  /** Every event of one kind, oldest first. */
  all(name: string): SeenEvent[] {
    return this.seen.filter((e) => e.name === name);
  }

  first(name: string): SeenEvent | undefined {
    return this.seen.find((e) => e.name === name);
  }

  /** The most recent event of one kind — for state that is replaced, not accumulated. */
  last(name: string): SeenEvent | undefined {
    return [...this.seen].reverse().find((e) => e.name === name);
  }

  /**
   * Waits until this screen has been sent `atLeast` events of this kind.
   *
   * A count rather than "one more than now", which is what this was first and
   * why it could not work: launching a question emits to the room inside the
   * request, so the event has already arrived by the time the caller gets the
   * response back and starts waiting. Waiting for the NEXT one then waits for
   * a question nobody asked.
   *
   * Counting from the start also makes the number itself an assertion — after
   * the fifth question every screen must be on its fifth reveal, no more.
   */
  async waitForCount(name: string, atLeast: number, timeoutMs = 8000): Promise<SeenEvent> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const events = this.all(name);
      if (events.length >= atLeast) return events[atLeast - 1];
      await new Promise((r) => setTimeout(r, 10));
    }
    const got = this.all(name).length;
    throw new Error(
      `${this.name}: wanted ${atLeast} "${name}" within ${timeoutMs}ms, saw ${got}. ` +
        `Events in all: ${[...new Set(this.seen.map((e) => e.name))].join(', ') || 'nothing'}`,
    );
  }

  /** Everything this screen was ever sent, as one string — for leak hunting. */
  transcript(): string {
    return JSON.stringify(this.seen);
  }

  disconnect() {
    this.socket.disconnect();
  }
}

/** Minimal HTTP client that speaks as one account. */
export function asUser(url: string, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${url}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed };
  };

  return {
    get: (path: string) => call('GET', path),
    post: (path: string, body?: unknown) => call('POST', path, body),
    patch: (path: string, body?: unknown) => call('PATCH', path, body),
    del: (path: string) => call('DELETE', path),
  };
}
