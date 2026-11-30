import { IsUUID } from 'class-validator';

/**
 * Was an inline type literal, which validated nothing. Both ids went straight
 * into Prisma `where` clauses, so a non-uuid answered with a 500 from the
 * database instead of a 400 — and a JSON object in place of a string is a
 * Prisma filter rather than a value, which is a shape worth refusing at the
 * door whether or not it reaches anything today.
 */
export class CastVoteDto {
  @IsUUID('4', { message: 'tournamentId должен быть uuid' })
  tournamentId: string;

  @IsUUID('4', { message: 'questionId должен быть uuid' })
  questionId: string;
}
