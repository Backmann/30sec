import * as Sentry from '@sentry/node';

// Initialize Sentry BEFORE any other code
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'production',
    tracesSampleRate: 0.1,
  });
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
