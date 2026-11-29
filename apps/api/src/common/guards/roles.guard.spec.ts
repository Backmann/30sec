import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from '../decorators/roles.decorator';

/**
 * A guard is only as good as its behaviour on the request it was not designed
 * for. These cases are all about that request.
 */

function contextFor(user: unknown): ExecutionContext {
  return {
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function guardRequiring(roles: string[] | undefined) {
  const reflector = new Reflector();
  jest
    .spyOn(reflector, 'getAllAndOverride')
    .mockImplementation((key) => (key === ROLES_KEY ? (roles as any) : undefined));
  return new RolesGuard(reflector);
}

describe('RolesGuard', () => {
  it('lets a matching role through', () => {
    expect(guardRequiring(['ADMIN']).canActivate(contextFor({ role: 'ADMIN' }))).toBe(true);
  });

  it('refuses a role that is not listed', () => {
    expect(guardRequiring(['ADMIN']).canActivate(contextFor({ role: 'USER' }))).toBe(false);
  });

  // The case that matters. This guard only ever sees a user because
  // JwtAuthGuard ran first. List it alone — or behind OptionalJwtAuthGuard,
  // which hands on a null — and the old `user.role` crashed: a TypeError
  // inside the guard, a 500 at the caller, and a Sentry trace that says
  // nothing about a missing guard. route-inventory.spec.ts refuses that
  // pairing at build time; this is the same answer at run time.
  it.each([[undefined], [null], [{}], [{ role: undefined }], [{ role: null }], [{ role: '' }]])(
    'refuses with 403 rather than crashing when the request carries %p',
    (user) => {
      const guard = guardRequiring(['ADMIN']);
      expect(() => guard.canActivate(contextFor(user))).toThrow(ForbiddenException);
    },
  );

  it('refuses when the request object itself is absent', () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['ADMIN'] as any);
    const ctx = {
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
      switchToHttp: () => ({ getRequest: () => undefined }),
    } as unknown as ExecutionContext;
    expect(() => new RolesGuard(reflector).canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('stays out of the way when the route declares no roles', () => {
    // Nest's convention: no metadata means this guard has nothing to say, and
    // the route's other guards decide. Which is exactly why a route carrying
    // @Roles() and no JwtAuthGuard cannot be caught here, and is caught by
    // the inventory test instead.
    expect(guardRequiring(undefined).canActivate(contextFor(undefined))).toBe(true);
  });
});
