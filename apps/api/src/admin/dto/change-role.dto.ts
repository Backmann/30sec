import { IsIn } from 'class-validator';

/** The roles the schema actually has. */
export const ROLES = ['USER', 'JUDGE', 'ADMIN', 'SUPERADMIN'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Was `@Body() body: { role: string }`, which validated nothing: a type
 * literal has no runtime class for ValidationPipe to check. The value went
 * into Prisma as `role as any`, so a misspelling answered with a 500 from the
 * database rather than a 400 from the API.
 */
export class ChangeRoleDto {
  @IsIn(ROLES, { message: `role должен быть одним из: ${ROLES.join(', ')}` })
  role: Role;
}
