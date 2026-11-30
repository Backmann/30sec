import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * The recovery and verification bodies.
 *
 * All three routes took an inline type literal —
 * `@Body() body: { email: string; code: string }` — which reads like a
 * contract and is not one: a type literal has no runtime class, so Nest's
 * ValidationPipe had nothing to check and skipped the body whole. Whitelist,
 * types, lengths, all of it.
 *
 * The one that mattered is the password on reset. RegisterDto allows 8 to 64
 * characters; reset validated nothing here, and the service checked only the
 * lower bound — so a password of any length at all went to argon2, on a route
 * reachable with a six-digit code.
 */

const CODE = /^[0-9]{6}$/;

export class VerifyEmailDto {
  @IsEmail({}, { message: 'Некорректный email' })
  email: string;

  @Matches(CODE, { message: 'Код состоит из 6 цифр' })
  code: string;
}

export class ForgotPasswordDto {
  @IsEmail({}, { message: 'Некорректный email' })
  email: string;
}

export class ResetPasswordDto {
  @IsEmail({}, { message: 'Некорректный email' })
  email: string;

  @Matches(CODE, { message: 'Код состоит из 6 цифр' })
  code: string;

  // Same bounds as RegisterDto. They have to agree: a rule that applies when
  // an account is created and not when its password is replaced is not a rule.
  @IsString()
  @MinLength(8, { message: 'Пароль минимум 8 символов' })
  @MaxLength(64, { message: 'Пароль максимум 64 символа' })
  newPassword: string;
}
