import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * What a publisher may change in their own card. Deliberately only contacts:
 * the name identifies them across schedules, reports and printed sheets, so it
 * stays with the administrators.
 */
export class UpdateMyContactsDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  mobilePhone?: string | null;

  @IsOptional()
  @IsEmail({}, { message: 'email must be a valid address' })
  @MaxLength(255)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string | null;

  /** His own wish: not on the map «where people live» (R-75). Never null. */
  @ValidateIf((_, v) => v !== undefined)
  @IsBoolean()
  homeOffMap?: boolean;
}
