import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AdminService } from './admin.service';

/**
 * Who may change whose role.
 *
 * There is one administrator today, so nothing here was ever exploited. The
 * rules are in because they cost nothing and because the failure they prevent
 * is not malice but a misclick: one wrong row in a user list and the owner's
 * account is a USER, with nobody left who can put it back.
 */

function serviceWith(user: { id: string; role: string } | null) {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(user),
      update: jest.fn(({ data, where }) =>
        Promise.resolve({ id: where.id, email: 'x@example.invalid', role: data.role }),
      ),
    },
  };
  const service = new AdminService(prisma as any, {} as any, {} as any);
  return { service, prisma };
}

const SUPER = { id: 'owner', role: 'SUPERADMIN' };
const ADMIN = { id: 'admin-1', role: 'ADMIN' };

describe('changeUserRole', () => {
  it('lets an administrator promote a player to judge', async () => {
    const { service, prisma } = serviceWith({ id: 'player-1', role: 'USER' });
    await expect(service.changeUserRole(ADMIN, 'player-1', 'JUDGE')).resolves.toMatchObject({
      role: 'JUDGE',
    });
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it('refuses when the account does not exist', async () => {
    const { service } = serviceWith(null);
    await expect(service.changeUserRole(ADMIN, 'nobody', 'JUDGE')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('refuses to let anyone change their own role', async () => {
    const { service, prisma } = serviceWith({ id: ADMIN.id, role: 'ADMIN' });
    await expect(service.changeUserRole(ADMIN, ADMIN.id, 'USER')).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses to let a SUPERADMIN change their own role either', async () => {
    // Including the owner: the lock-yourself-out case is the same one.
    const { service } = serviceWith({ id: SUPER.id, role: 'SUPERADMIN' });
    await expect(service.changeUserRole(SUPER, SUPER.id, 'USER')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('refuses to let an ADMIN hand out SUPERADMIN', async () => {
    const { service, prisma } = serviceWith({ id: 'player-1', role: 'USER' });
    await expect(service.changeUserRole(ADMIN, 'player-1', 'SUPERADMIN')).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses to let an ADMIN demote the SUPERADMIN', async () => {
    const { service } = serviceWith({ id: 'owner', role: 'SUPERADMIN' });
    await expect(service.changeUserRole(ADMIN, 'owner', 'USER')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('lets a SUPERADMIN grant SUPERADMIN to somebody else', async () => {
    const { service } = serviceWith({ id: 'admin-2', role: 'ADMIN' });
    await expect(service.changeUserRole(SUPER, 'admin-2', 'SUPERADMIN')).resolves.toMatchObject({
      role: 'SUPERADMIN',
    });
  });

  it('lets a SUPERADMIN demote another SUPERADMIN', async () => {
    const { service } = serviceWith({ id: 'admin-2', role: 'SUPERADMIN' });
    await expect(service.changeUserRole(SUPER, 'admin-2', 'ADMIN')).resolves.toMatchObject({
      role: 'ADMIN',
    });
  });
});
