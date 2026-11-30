/**
 * Test setup for the API.
 *
 * Scope is deliberate: these are unit tests over pure logic — the rules of a
 * match, phase derivation, secret redaction. They need no database, no Redis,
 * no network and no generated Prisma client, which means they run anywhere,
 * including a machine that cannot reach the Prisma binaries.
 *
 * Tests that need a database are a separate concern and will want their own
 * project entry here, with a throwaway Postgres to point at.
 */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/apps/**/*.spec.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: ['apps/api/src/common/**/*.ts'],
  // The project ships with strict: false; tests should not be held to a
  // different bar than the code they cover.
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
