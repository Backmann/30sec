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

import { NestFactory, Reflector } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AuditLogInterceptor } from './common/interceptors/audit-log.interceptor';
import { AnswerDisclosureInterceptor } from './common/interceptors/answer-disclosure.interceptor';
import { resolveCorsOrigin } from './common/cors';
import { PrismaService } from './prisma/prisma.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Global prefix: /api
  app.setGlobalPrefix('api');

  // Validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Global exception filter
  app.useGlobalFilters(new AllExceptionsFilter());

  // Audit log interceptor (auto-logs admin actions), and the last door before
  // a response leaves: no correct answers to anyone who is not running or
  // judging the game, unless the route says @RevealsAnswers().
  const prisma = app.get(PrismaService);
  app.useGlobalInterceptors(
    new AuditLogInterceptor(prisma),
    new AnswerDisclosureInterceptor(app.get(Reflector)),
  );

  // CORS. Fails closed: in production a missing APP_URL stops the boot rather
  // than falling back to "every site on the internet".
  app.enableCors({
    origin: resolveCorsOrigin(process.env),
    credentials: true,
  });

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 30sec. API running on port ${port}`);
  console.log(`🔒 Security: rate limiting, audit logs, exception filter active`);
}
bootstrap();
