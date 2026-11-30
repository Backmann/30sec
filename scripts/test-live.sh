#!/bin/sh
# Play a whole match against the real API and check what every screen saw.
#
#   ./scripts/test-live.sh
#
# This starts the application itself — not services built by hand with stubs,
# but AppModule with its global pipeline, the websocket gateway, Redis-backed
# game state and the server's own timers — and attaches socket.io clients to
# it as four players, a spectator, an onlooker and the host's screen. Then it
# plays six questions and asserts what each of them was sent, and when.
#
# It exists because the live game is fed by two transports: a player's screen
# listens on the socket, the host's screen polls /live-state, and neither one
# feeds every screen. A fault in either is invisible from the other, the
# server stays healthy and the unit tests stay green — while the people in the
# match see different things. Nothing below this level has two clients, so
# nothing below this level can notice.
#
# The clock is the only thing that differs from a live match: READING_MS and
# ANSWERING_MS come down to a fraction of a second, so six questions take
# seconds instead of five minutes. The code path is the same one.
#
# Same arrangement as scripts/test-integration.sh: everything in containers,
# its own compose project, no published ports, tmpfs data, torn down on the
# way out whether it passed or not.
#
# Exits non-zero if any assertion fails.

set -e

cd "$(dirname "$0")/.."

COMPOSE_FILE=docker-compose.test.yml
PROJECT=30sec-test
TEST_IMAGE=30sec-api-test
NETWORK="${PROJECT}_default"
TEST_DB_URL="postgresql://test:test@postgres-test:5432/sec30_test?schema=public"

cleanup() {
  echo ""
  echo "Removing the throwaway database and Redis…"
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE" down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

echo "Starting throwaway database and Redis…"
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" up -d --wait

echo "Building the test image…"
docker build --target builder -t "$TEST_IMAGE" . >/dev/null

echo "Pushing schema and playing the match…"
echo ""
docker run --rm --network "$NETWORK" \
  -e DATABASE_URL="$TEST_DB_URL" \
  "$TEST_IMAGE" \
  sh -c "npx prisma db push --skip-generate --accept-data-loss >/dev/null && npx jest --config jest.e2e.config.js"
