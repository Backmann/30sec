import * as Sentry from '@sentry/node';
import { sentryOptions } from './common/sentry-options';

// Initialize Sentry BEFORE any other code. The import above pulls in nothing
// of ours, so this still runs before the application modules are loaded —
// which is what lets the instrumentation patch them.
if (process.env.SENTRY_DSN) {
  // The options are built in common/sentry-options, where the two decisions
  // worth reviewing live: the database username never leaves the machine, and
  // the fifteen auto-instrumentations for libraries this API does not use are
  // not loaded into production.
  Sentry.init(sentryOptions(process.env) as Parameters<typeof Sentry.init>[0]);
  console.log('✓ Sentry initialized');
}

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // The prefix, validation, exception filter, interceptors and CORS live in
  // app.setup, so the live-match test boots the same API rather than a
  // lookalike. See the comment there.
  configureApp(app);

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 30sec. API running on port ${port}`);
  console.log(`🔒 Security: rate limiting, audit logs, exception filter active`);
}
bootstrap();
