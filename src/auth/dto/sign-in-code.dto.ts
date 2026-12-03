import { IsString, MaxLength } from 'class-validator';

/** A sign-in code as typed: any case, spacing, a dash, Cyrillic twins. */
export class SignInCodeDto {
  @IsString()
  @MaxLength(32)
  code!: string;
}
