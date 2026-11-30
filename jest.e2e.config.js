/**
 * The live-match test: the whole application, real sockets, real timers.
 *
 * Its own config because it needs things the other two deliberately avoid — a
 * database, Redis, an open port, and a minute of patience. The unit tests run
 * anywhere; the integration tests need a database; this one needs the
 * application itself to be running, with clients attached to it.
 *
 * Run through scripts/test-live.sh, which starts both containers, pushes the
 * schema and tears everything down afterwards.
 */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/apps/**/*.e2e-spec.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // A match is played in real time, only faster. The cases wait on events.
  testTimeout: 120_000,
  // One application, one database, one set of game timers: these cannot share.
  maxWorkers: 1,
  // Sockets and Redis connections can outlive the test that opened them; this
  // says so out loud instead of letting the run hang.
  forceExit: true,
  detectOpenHandles: true,
  transform: {
    '^.+\\.ts$': ['ts-jest', { diagnostics: { warnOnly: true } }],
  },
};
