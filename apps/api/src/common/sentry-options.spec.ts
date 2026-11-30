import { getDefaultIntegrations } from '@sentry/node';
import {
  SCRUBBED_SPAN_ATTRIBUTES,
  keepIntegration,
  scrubSpanAttributes,
  sentryOptions,
} from './sentry-options';

describe('which Sentry integrations stay on', () => {
  // The list is a denylist of fifteen names. Written as an allowlist of the
  // four libraries we use, the same filter would have removed
  // OnUncaughtException, OnUnhandledRejection, LinkedErrors, ContextLines and
  // RequestData — leaving an API that reports nothing when it crashes. These
  // are the names that must survive the filter.
  it.each([
    'OnUncaughtException',
    'OnUnhandledRejection',
    'LinkedErrors',
    'ContextLines',
    'RequestData',
    'Http',
    'InboundFilters',
    'FunctionToString',
    'Console',
    'Modules',
  ])('keeps %s, which is what makes reporting work', (name) => {
    expect(keepIntegration(name)).toBe(true);
  });

  it.each(['Express', 'Nest', 'Postgres', 'Redis'])('keeps %s, which we use', (name) => {
    expect(keepIntegration(name)).toBe(true);
  });

  it.each(['Mysql', 'Mysql2', 'Mongoose', 'Mongo', 'Tedious', 'Amqplib', 'Kafka', 'Graphql'])(
    'drops %s, which patches a library that is not here',
    (name) => {
      expect(keepIntegration(name)).toBe(false);
    },
  );

  // Asserted against Sentry's real defaults rather than a list copied by
  // hand: an upgrade that adds an instrumentation would otherwise turn it on
  // here without anybody deciding to.
  it('leaves Sentry its own machinery and keeps the count sane', () => {
    const defaults = getDefaultIntegrations({ tracesSampleRate: 0.1 }).map((i) => i.name);
    const kept = defaults.filter(keepIntegration);

    expect(defaults.length).toBeGreaterThan(25);
    expect(kept.length).toBe(defaults.length - 15);
    expect(kept).toContain('OnUncaughtException');
    expect(kept).toContain('Postgres');
    expect(kept).not.toContain('Mysql');
  });
});

describe('scrubSpanAttributes', () => {
  it('removes the database username from a span', () => {
    const span = { description: 'SELECT 1', data: { 'db.user': 'u30sec', 'db.system': 'postgresql' } };
    scrubSpanAttributes(span);
    expect(span.data['db.user']).toBeUndefined();
    // What makes the span useful is left alone.
    expect(span.data['db.system']).toBe('postgresql');
  });

  it.each(SCRUBBED_SPAN_ATTRIBUTES)('removes %s', (key) => {
    const span: any = { data: { [key]: 'secret' } };
    scrubSpanAttributes(span);
    expect(span.data[key]).toBeUndefined();
  });

  it('reaches child spans and the trace context of a transaction', () => {
    const event: any = {
      contexts: { trace: { data: { 'db.user': 'u30sec' } } },
      spans: [
        { data: { 'db.user': 'u30sec' } },
        { attributes: { 'db.connection_string': 'postgresql://u30sec@127.0.0.1/db' } },
      ],
    };
    scrubSpanAttributes(event);
    expect(JSON.stringify(event)).not.toContain('u30sec');
  });

  it('handles both spellings, data and attributes', () => {
    const span: any = { data: { 'db.user': 'a' }, attributes: { 'db.user': 'b' } };
    scrubSpanAttributes(span);
    expect(span.data['db.user']).toBeUndefined();
    expect(span.attributes['db.user']).toBeUndefined();
  });

  it.each([[null], [undefined], ['a string'], [42], [{}], [{ spans: [] }]])(
    'survives %p',
    (value) => {
      expect(() => scrubSpanAttributes(value as any)).not.toThrow();
    },
  );

  it('returns the same object, because Sentry expects its event back', () => {
    const span = { data: {} };
    expect(scrubSpanAttributes(span)).toBe(span);
  });
});

describe('sentryOptions', () => {
  it('never turns on the setting that sends headers and cookies', () => {
    // With sendDefaultPii on, every event carries the Authorization header.
    expect(sentryOptions({ SENTRY_DSN: 'x' }).sendDefaultPii).toBe(false);
  });

  it('defaults the environment to production', () => {
    expect(sentryOptions({}).environment).toBe('production');
    expect(sentryOptions({ NODE_ENV: 'development' }).environment).toBe('development');
  });

  it('wires both scrubbing hooks', () => {
    const options = sentryOptions({ SENTRY_DSN: 'x' });
    const span: any = { data: { 'db.user': 'u30sec' } };
    expect(options.beforeSendSpan(span).data['db.user']).toBeUndefined();
    const event: any = { spans: [{ data: { 'db.user': 'u30sec' } }] };
    expect(JSON.stringify(options.beforeSendTransaction(event))).not.toContain('u30sec');
  });

  it('filters the integrations it is handed', () => {
    const options = sentryOptions({ SENTRY_DSN: 'x' });
    const kept = options.integrations([{ name: 'Postgres' }, { name: 'Mysql' }, { name: 'Http' }]);
    expect(kept.map((i) => i.name)).toEqual(['Postgres', 'Http']);
  });
});
