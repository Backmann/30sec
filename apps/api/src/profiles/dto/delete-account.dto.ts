import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Was an inline type literal, so the value reached argon2.verify unchecked:
 * a JSON object in place of the password threw inside the hash comparison and
 * answered 500.
 */
export class DeleteAccountDto {
  @IsString()
  @MinLength(1, { message: 'Введите пароль для подтверждения' })
  @MaxLength(64)
  confirmPassword: string;
}
