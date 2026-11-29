import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';

/**
 * Lets a request through only if its user holds one of the roles the route
 * requires.
 *
 * Two details that look like nothing and are not:
 *
 * It reads `request.user` defensively. This guard only ever sees a user
 * because JwtAuthGuard ran first and put one there — `@UseGuards(JwtAuthGuard,
 * RolesGuard)`. Written as `user.role`, the day someone lists this guard
 * without the other one (or behind OptionalJwtAuthGuard, which hands on a
 * null), an anonymous request stops being refused and starts crashing: a
 * TypeError deep in the guard, a 500 to the caller, and a stack trace in
 * Sentry that says nothing about a missing guard. route-inventory.spec.ts
 * refuses that pairing at build time; this is the same answer at run time.
 *
 * And no roles declared means no restriction — the route's own guards decide.
 * That is Nest's convention, and it is why a route with @Roles() and nothing
 * else must be caught by the inventory test: this guard alone cannot tell the
 * difference between "open on purpose" and "guard forgotten".
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles) {
      return true;
    }

    const user = context.switchToHttp().getRequest()?.user;
    if (!user?.role) {
      throw new ForbiddenException('Недостаточно прав');
    }
    return requiredRoles.includes(user.role);
  }
}
