import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { RemovalReason } from '../../common/enums/removal-reason.enum';

export class RemovePublisherDto {
  @IsEnum(RemovalReason)
  reason!: RemovalReason;

  @IsOptional()
  @Transform(({ value }) =>
    value === '' || value === null ? undefined : value,
  )
  @IsDateString()
  date?: string;

  @IsOptional()
  @IsString()
  note?: string;

  /**
   * Ignored since 6 December 2026 (users audit, Д1): a departure closes the
   * sign-in always — unticked, the box left a departed card able to read the
   * congregation's data. Kept only so that an app from before is not refused
   * for sending it; a restore within 30 days opens the sign-in again.
   */
  @IsOptional()
  @IsBoolean()
  closeAccount?: boolean;
}
