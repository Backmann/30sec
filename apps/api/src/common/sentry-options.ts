/**
 * What this API tells Sentry, and what it keeps to itself.
 *
 * Two things prompted this file. The first is an advisory against a dozen
 * @opentelemetry/instrumentation-* packages: "Multiple
 * @opentelemetry/instrumentation-* packages expose database username via
 * unconditional db.user span attribute". Sentry's tracing pulls those
 * packages in, the Postgres one applies to us, and the effect is that the
 * production database username is attached to every database span and sent
 * off the machine. It is only a username, and Postgres listens on 127.0.0.1
 * — but it is a credential half, it was never meant to leave, and the only
 * published fix is @sentry/node 11, three majors away.
 *
 * The second is that Sentry switches on nineteen auto-instrumentations by
 * default, for Amqplib, Fastify, Graphql, Hapi, Kafka, Koa, Mongo, Mongoose,
 * Mysql, Mysql2, Tedious and more. This API uses four of them. The other
 * fifteen are code loaded into the production process, patching libraries
 * that are not there, and they are what most of those advisories are about.
 *
 * So: keep the four, drop the fifteen, and strip the username on the way out.
 * That closes the one advisory with a real effect here without a major
 * upgrade, and shrinks what runs in production at the same time.
 */

/**
 * Auto-instrumentations for libraries this API does not talk to.
 *
 * A denylist, not an allowlist, and that distinction is the whole safety of
 * this file. With tracing on, Sentry's defaults are 33 integrations, and only
 * nineteen of them are the database and framework instrumentations; the rest
 * are what makes error reporting work at all — OnUncaughtException,
 * OnUnhandledRejection, LinkedErrors, ContextLines, RequestData. Keeping a
 * list of "the four we use" and filtering to it would have silently thrown
 * those away and left an API that reports nothing on a crash.
 *
 * Of the nineteen, this API uses Express, Nest, Postgres and Redis. These are
 * the other fifteen.
 */
const UNUSED_INTEGRATIONS = new Set([
  'Amqplib',
  'Connect',
  'Fastify',
  'GenericPool',
  'Graphql',
  'Hapi',
  'Kafka',
  'Koa',
  'LruMemoizer',
  'Mongo',
  'Mongoose',
  'Mysql',
  'Mysql2',
  'Tedious',
  'vercelAI',
]);

/**
 * Span attributes that name a credential or a person. `db.user` is the
 * database username; the others are the spellings OpenTelemetry and Sentry
 * have used for the same thing across versions, listed so an upgrade that
 * renames it does not quietly reopen this.
 */
export const SCRUBBED_SPAN_ATTRIBUTES: readonly string[] = [
  'db.user',
  'db.username',
  'db.connection_string',
  'net.peer.name',
];

export function keepIntegration(name: string): boolean {
  return !UNUSED_INTEGRATIONS.has(name);
}

/**
 * Removes credential-bearing attributes from a span, its children and the
 * trace context. Returns the same object: Sentry hands us the event it is
 * about to send and expects it back, so this edits in place rather than
 * rebuilding a shape we do not own.
 */
export function scrubSpanAttributes<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const node = value as Record<string, any>;

  for (const bag of ['data', 'attributes'] as const) {
    const held = node[bag];
    if (held && typeof held === 'object') {
      for (const key of SCRUBBED_SPAN_ATTRIBUTES) delete held[key];
    }
  }

  if (Array.isArray(node.spans)) node.spans.forEach((span: unknown) => scrubSpanAttributes(span));
  if (node.contexts?.trace) scrubSpanAttributes(node.contexts.trace);

  return value;
}

/**
 * The options passed to Sentry.init. Built from the environment rather than
 * reading process.env inline, so the decisions above can be asserted.
 */
export function sentryOptions(env: { SENTRY_DSN?: string; NODE_ENV?: string }) {
  return {
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV || 'production',
    tracesSampleRate: 0.1,

    // Explicit rather than relying on the default. With this on, Sentry
    // attaches cookies, headers and IP addresses to every event — including
    // the Authorization header.
    sendDefaultPii: false,

    integrations: (defaults: Array<{ name: string }>) =>
      defaults.filter((integration) => keepIntegration(integration.name)),

    beforeSendSpan: (span: any) => scrubSpanAttributes(span),
    beforeSendTransaction: (event: any) => scrubSpanAttributes(event),
  };
}
