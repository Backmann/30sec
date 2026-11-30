/**
 * Integration tests: real Prisma against a real (throwaway) Postgres.
 *
 * Kept apart from the unit config because these have requirements the unit
 * tests deliberately do not: a database to point at, a schema pushed into it,
 * and enough time to talk to it. Mixing them would mean the fast tests could
 * no longer run anywhere.
 *
 * Run through scripts/test-integration.sh, which starts the database, pushes
 * the schema and stops it afterwards.
 */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/apps/**/*.int-spec.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // A database round-trip is slower than a pure function; the default 5s is
  // tight for a test that seeds a tournament first.
  testTimeout: 30_000,
  // These share one database, so they cannot run in parallel: truncating
  // tables under another worker's feet produces failures that look like logic
  // bugs and are not.
  maxWorkers: 1,
  setupFilesAfterEnv: ['<rootDir>/apps/api/test/setup-integration.ts'],
  transform: {
    // Diagnostics are fatal rather than warnings.
    //
    // They were warnings, and that made a test that does not type-check pass
    // anyway. It bit on 30.11.2026: two services gained a constructor
    // dependency, an integration spec went on building them by hand with the
    // old argument list, and the suite stayed green — one of the two paths
    // silently stopped running because the missing dependency threw a
    // TypeError that the code around it swallowed. A type error in a test is
    // a broken test, and this is the deploy gate.
    '^.+\\.ts$': ['ts-jest', { diagnostics: { warnOnly: false } }],
  },
};
