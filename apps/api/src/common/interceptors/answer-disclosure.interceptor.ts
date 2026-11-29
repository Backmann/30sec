import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { maySeeAnswers, redactAnswers } from '../answer-disclosure';
import { REVEALS_ANSWERS_KEY } from '../decorators/reveals-answers.decorator';

/**
 * The last door before a response leaves the API: it removes correct answers
 * from anything going to a viewer who is not an administrator or a judge.
 *
 * Why a blanket interceptor rather than a fix in each handler. The leaks this
 * closes were not written by someone ignoring a rule — they were written by
 * someone adding a Prisma `include` three layers below the handler, where no
 * rule is visible. Six endpoints, six authors' intentions, one shared secret.
 * A guard at the exit is the only place that covers the endpoint nobody has
 * written yet, and that endpoint is the one that will leak.
 *
 * It is deliberately blunt:
 *   - privileged viewer → untouched, because every admin screen needs answers;
 *   - route marked @RevealsAnswers() → untouched, and that handler owns the
 *     decision (the vote results after the match, the live reveal, a player's
 *     own history of finished matches);
 *   - anything else → redacted, whatever the handler thought it was sending.
 *
 * HTTP only. WebSocket payloads are built by hand in RealtimeService and the
 * reveal is their whole purpose (`judgements_revealed` carries the answer to
 * everyone watching, once judging has happened); running this over them would
 * break the game rather than protect it.
 */
@Injectable()
export class AnswerDisclosureInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();

    const reveals = this.reflector.getAllAndOverride<boolean>(REVEALS_ANSWERS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (reveals) return next.handle();

    // The role carried by the access token. The same source RolesGuard uses,
    // so this is no weaker than the route's own protection — and a privileged
    // viewer hitting a route that strips answers would see an empty screen,
    // which is why the exemption is by role and not by route.
    const role = context.switchToHttp().getRequest()?.user?.role;
    if (maySeeAnswers(role)) return next.handle();

    return next.handle().pipe(map((body) => redactAnswers(body)));
  }
}
