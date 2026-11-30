import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AuditLogInterceptor } from './common/interceptors/audit-log.interceptor';
import { AnswerDisclosureInterceptor } from './common/interceptors/answer-disclosure.interceptor';
import { resolveCorsOrigin } from './common/cors';
import { PrismaService } from './prisma/prisma.service';

/**
 * Everything that turns a bare Nest application into this API.
 *
 * It was inline in bootstrap(), which meant a test could boot AppModule and
 * get something that is not the API: no prefix, no validation, no exception
 * filter, and — since yesterday — no answer-disclosure interceptor. A test
 * against that shape proves nothing about what runs in production, and would
 * quietly pass while the real thing leaked.
 *
 * So the pipeline lives here, and both callers use it: main.ts and the live
 * match harness. The one difference is CORS, which the harness does not want
 * (resolveCorsOrigin stops the boot outside a configured environment, by
 * design) — so it is a flag rather than a second copy of this function.
 */
export function configureApp(app: INestApplication, opts: { cors?: boolean } = {}) {
  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new AllExceptionsFilter());

  // The audit log, and the last door before a response leaves: no correct
  // answers to anyone who is not running or judging the game, unless the route
  // says @RevealsAnswers().
  app.useGlobalInterceptors(
    new AuditLogInterceptor(app.get(PrismaService)),
    new AnswerDisclosureInterceptor(app.get(Reflector)),
  );

  if (opts.cors !== false) {
    // Fails closed: in production a missing APP_URL stops the boot rather than
    // falling back to "every site on the internet".
    app.enableCors({
      origin: resolveCorsOrigin(process.env),
      credentials: true,
    });
  }

  return app;
}
